/**
 * TASK-1080 C1 — the agent drawer: test-target selector (#6), deep-linked tab (#25), "Open vN"
 * lands on Overview (#26), confirmed assignment changes (#11 #12) with OCC recovery (#20), the
 * dirty guard (#13 #14) and the pin count in Deprecate (#15).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { Agent, AgentAssignment, AgentLineage } from '../../api/types';
import { AgentLineageDrawer } from '../agent-detail';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-1',
    tenantId: 'tnt-1',
    slug: 'clinic-summarizer',
    name: 'Clinic summarizer',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 1,
    parentVersionId: null,
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'PUBLISHED',
    isActive: true,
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
    publishedAt: '2026-09-02T10:00:00.000Z',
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

const ACTIVE = agent();
const DRAFT = agent({ id: 'a-2', versionNumber: 2, status: 'DRAFT', isActive: false, publishedAt: null, updatedAt: '2026-09-03T10:00:00.000Z' });

function lineage(rows: Agent[]): AgentLineage {
  const active = rows.find((row) => row.isActive) ?? null;
  const draft = rows.find((row) => row.status === 'DRAFT' || row.status === 'VALIDATED') ?? null;
  return {
    slug: 'clinic-summarizer',
    name: 'Clinic summarizer',
    task: 'TEXT_GENERATION',
    versionCount: rows.length,
    latestVersionNumber: Math.max(...rows.map((row) => row.versionNumber)),
    deprecatedCount: 0,
    active: active ? { id: active.id, versionNumber: active.versionNumber, publishedAt: active.publishedAt, publishedBy: null, modelSlug: active.modelSlug, compiledConfigChecksum: null } : null,
    draft: draft ? { id: draft.id, versionNumber: draft.versionNumber, status: 'DRAFT', updatedAt: draft.updatedAt } : null,
    assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 },
    origin: { sourceTenantId: null, sourceSlug: null },
    tags: [],
    updatedAt: '2026-09-03T10:00:00.000Z',
    hidden: false,
  };
}

const CATALOGUE = {
  providers: [{ id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 1 }],
  models: [{ id: 'm-1', slug: 'lms-gemma', name: 'Gemma 4 E2B', taskType: 'TEXT_GENERATION', providerId: 'hope', provider: 'lm-studio', providerClass: 'engine-served', readiness: 'ready', readinessCheckedAt: null, readinessDetail: null, usable: true, unusableReason: null }],
};

type Handler = (path: string, method: string) => Response | Promise<Response> | null;

function stubFetch(rows: Agent[], assignments: AgentAssignment[] = [], extra: Handler = () => null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      const special = await extra(path, method);
      if (special) return special;
      for (const row of rows) {
        if (path === `/api/hope/admin/agents/${row.id}`) return Response.json(row, { headers: { etag: `"${row.version}"` } });
        if (path === `/api/hope/admin/agents/${row.id}/versions`) return Response.json(rows);
      }
      if (path === '/api/hope/admin/agent-assignments') return Response.json(assignments);
      if (path === '/api/hope/admin/departments') return Response.json({ data: [] });
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json(CATALOGUE);
      if (path === '/api/hope/admin/consultation-context-schemas') return Response.json([]);
      if (path === '/api/hope/admin/prompt-templates') return Response.json({ data: [] });
      if (path.startsWith('/api/hope/admin/action-confirmations')) return Response.json({ items: [] });
      return Response.json({ message: `unhandled ${path}` }, { status: 404 });
    }),
  );
}

function assignment(overrides: Partial<AgentAssignment> = {}): AgentAssignment {
  return { id: 'as-1', tenantId: 'tnt-1', scope: 'TENANT', scopeId: null, task: 'TEXT_GENERATION', agentSlug: 'clinic-summarizer', selectorTags: [], createdAt: '', updatedAt: '', version: 3, ...overrides };
}

async function openTab(name: string) {
  fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0 });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  cleanup();
});

describe('AgentLineageDrawer — TASK-1080', () => {
  // TASK-1114 OD-1 — #6 (choose draft or live, the billed-call note) moved with the test into the
  // Agent Studio header and is asserted there (`studio/__tests__/agent-studio.task1114.test.tsx`).
  it('#25 opens on the deep-linked tab, which offers the draft and the live version in the Agent Studio', async () => {
    stubFetch([ACTIVE, DRAFT]);
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE, DRAFT])} onOpenChange={vi.fn()} initialTab="test" />);

    const link = await screen.findByRole('link', { name: /Open in Studio/ });
    expect(link.getAttribute('href')).toBe('/agents/clinic-summarizer/studio');
    expect(screen.getByText(/the open draft or the live version/)).toBeTruthy();
  });

  it('#26 "Open vN" shows that version on the Overview tab', async () => {
    stubFetch([ACTIVE, DRAFT]);
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE, DRAFT])} onOpenChange={vi.fn()} />);
    await openTab('Versions');
    fireEvent.click(await screen.findByRole('button', { name: 'Open v2' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('data-state')).toBe('active'));
  });

  it('#11 removing the only assignment always confirms and names AGENT_NOT_ASSIGNED', async () => {
    stubFetch([ACTIVE], [assignment()]);
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE])} onOpenChange={vi.fn()} />);
    await openTab('Assignments');
    fireEvent.click(await screen.findByRole('button', { name: /Remove the Tenant assignment/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/AGENT_NOT_ASSIGNED/)).toBeTruthy();
  });

  it('#12 setting the tenant default names the agent it replaces', async () => {
    stubFetch([ACTIVE], [assignment({ agentSlug: 'other-agent' })]);
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE])} onOpenChange={vi.fn()} />);
    await openTab('Assignments');
    fireEvent.click(await screen.findByRole('button', { name: 'Set as tenant default' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getAllByText(/other-agent/).length).toBeGreaterThan(0);
  });

  it('#20 a stale assignment write shows the conflict alert instead of a toast', async () => {
    stubFetch([ACTIVE], [assignment({ agentSlug: 'other-agent' })], (path, method) =>
      path === '/api/hope/admin/agent-assignments' && method === 'PATCH' ? Response.json({ statusCode: 412, message: 'Precondition Failed' }, { status: 412 }) : null,
    );
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE])} onOpenChange={vi.fn()} />);
    await openTab('Assignments');
    fireEvent.click(await screen.findByRole('button', { name: 'Set as tenant default' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Set assignment' }));
    expect(await screen.findByText(/changed by someone else/i)).toBeTruthy();
  });

  it('#13 #14 unsaved edits disable Validate/Publish and Cancel asks before discarding', async () => {
    stubFetch([ACTIVE, DRAFT]);
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE, DRAFT])} onOpenChange={vi.fn()} />);
    await openTab('Draft');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Renamed' } });

    await waitFor(() => expect((screen.getByRole('button', { name: 'Validate' }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getAllByText(/Save your edits first/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText(/Discard unsaved changes/)).toBeTruthy();
  });

  it('#15 Deprecate states how many published workflows pin the version', async () => {
    stubFetch([ACTIVE], [], (path) =>
      path === '/api/hope/admin/agents/clinic-summarizer/versions/1/usage' ? Response.json({ count: 2, publishedWorkflows: [{ slug: 'visit-flow', versionNumber: 4, isActive: true }, { slug: 'old-flow', versionNumber: 1, isActive: false }] }) : null,
    );
    renderWithProviders(<AgentLineageDrawer slug="clinic-summarizer" lineage={lineage([ACTIVE])} onOpenChange={vi.fn()} />);
    await openTab('Versions');
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Actions for v1' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: /Deprecate v1/ }));
    expect(await screen.findByText(/2 published workflows pin v1/)).toBeTruthy();
    expect(screen.getByText(/visit-flow v4/)).toBeTruthy();
  });
});
