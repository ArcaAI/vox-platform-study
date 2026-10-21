/**
 * `WorkflowStudioEditor` — TASK-1080 lane C3a (Workflow Studio audit, Wave 2).
 *
 *  - F-02 "Reload latest" after a 412 re-hydrated the graph WITHOUT its settings, so the next Save
 *    silently wiped the workflow's connections / sources / context schema (data loss).
 */
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { WorkflowStudioEditor } from '../workflow-studio-editor';
import type { WorkflowDefinition, WorkflowNodeDescriptor } from '../../api/types';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

interface CanvasStubProps {
  nodes?: readonly Record<string, unknown>[];
  emptyState?: ReactNode;
  onNodesChange?: (next: { id: string; position: { x: number; y: number } }[]) => void;
}
const canvas = vi.hoisted(() => ({ last: null as null | CanvasStubProps }));
vi.mock('@arcaai/ui/components/workflow-canvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arcaai/ui/components/workflow-canvas')>();
  return {
    ...actual,
    WorkflowCanvas: (props: CanvasStubProps) => {
      canvas.last = props;
      return <div data-testid="canvas-stub" />;
    },
  };
});
const palette = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('../palette', () => ({
  PaletteRail: (props: Record<string, unknown>) => {
    palette.last = props;
    return <div data-testid="palette-stub" />;
  },
}));
const inspector = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('../inspector', () => ({
  InspectorPanel: (props: Record<string, unknown> & { problemsSlot?: ReactNode }) => {
    inspector.last = props;
    return <div data-testid="inspector-stub">{props.tab === 'problems' ? props.problemsSlot : null}</div>;
  },
}));
vi.mock('../test-tab', () => ({ TestTab: () => <div data-testid="test-tab" />, useNodeLastRuns: () => ({}) }));
vi.mock('../integration-tab', () => ({ IntegrationTab: () => <div data-testid="integration-tab" /> }));
vi.mock('../../api/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/hooks')>();
  return { ...actual, useAgentOptions: () => ({ data: [], isLoading: false }) };
});

function definition(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    id: 'd-1',
    tenantId: 'tnt-1',
    slug: 'discharge_summary',
    name: 'Discharge Summary',
    description: null,
    paletteKey: 'core',
    versionNumber: 1,
    parentVersionId: null,
    status: 'DRAFT',
    graph: { version: 1, nodes: [], edges: [] },
    graphChecksum: 'chk',
    compiledConfig: null,
    compiledConfigChecksum: null,
    registryChecksum: null,
    validationReport: null,
    needsReview: false,
    validatedAt: null,
    publishedAt: null,
    deprecatedAt: null,
    isActive: false,
    resourceStatus: 'ENABLED',
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
    version: 1,
    tags: [],
    ...overrides,
  };
}

function descriptor(type: string): WorkflowNodeDescriptor {
  return {
    type,
    implemented: true,
    activityName: type,
    classes: ['annotation'],
    paletteKey: 'core',
    critical: false,
    externalWrite: false,
    defaultTimeoutSeconds: 30,
    defaultMaxAttempts: 1,
    entitlementKey: null,
    configSchema: null,
    deprecated: false,
    replacedBy: null,
    inputs: [],
    outputs: [],
  };
}
const NOTE = descriptor('core.note');

const LOADED_SETTINGS = { connections: ['api'], sources: ['consultation'] };
const SERVER_SETTINGS = { connections: ['api', 'sse'], sources: ['consultation'], contextSchemaRef: { schemaId: 's-1' } };

const withSettings = (settings: Record<string, unknown>, overrides: Partial<WorkflowDefinition> = {}) =>
  definition({
    graph: { version: 1, nodes: [{ id: 'n1', type: 'core.note', config: {}, position: { x: 10, y: 10 } }], edges: [], settings } as WorkflowDefinition['graph'],
    ...overrides,
  });

interface RecordedCall {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function installFetchMock(responder: (call: RecordedCall, calls: RecordedCall[]) => Response | undefined = () => undefined): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const call: RecordedCall = {
        path: new URL(url, 'http://test.local').pathname,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      };
      calls.push(call);
      return responder(call, calls) ?? Response.json([]);
    }),
  );
  return calls;
}

const patches = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'PATCH');
const moveNode = () =>
  act(() => {
    canvas.last?.onNodesChange?.([{ id: 'n1', position: { x: 400, y: 250 } }]);
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  cleanup();
  canvas.last = null;
  inspector.last = null;
  palette.last = null;
  push.mockReset();
});

describe('WorkflowStudioEditor — "Reload latest" keeps the server’s settings (F-02)', () => {
  it('hydrates graph.settings from the fresh row, so the next Save does not wipe them', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    const calls = installFetchMock((call, all) => {
      if (call.method === 'PATCH' && patches(all).length === 1) return Response.json({ message: 'Precondition Failed' }, { status: 412 });
      if (call.method === 'PATCH') return Response.json({ id: 'd-1', version: 4 }, { headers: { etag: '"4"' } });
      if (call.method === 'GET' && /\/admin\/workflow-definitions\/d-1$/.test(call.path)) {
        return Response.json(withSettings(SERVER_SETTINGS, { version: 3 }), { headers: { etag: '"3"' } });
      }
      return undefined;
    });
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS)} etag='"1"' registryNodes={[NOTE]} />);

    moveNode();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: /reload latest/i }));
    await reloadConfirmed();
    await waitFor(() => expect(screen.getByText('All changes saved.')).toBeTruthy());

    moveNode();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(2));
    expect((patches(calls)[1].body as { graph: { settings?: unknown } }).graph.settings).toEqual(SERVER_SETTINGS);
  });
});

/** The reload confirmation — whichever surface asks (F-30 moves it into a ConfirmDialog). */
async function reloadConfirmed(): Promise<void> {
  const dialogConfirm = screen.queryByRole('button', { name: /discard and reload/i });
  if (dialogConfirm) fireEvent.click(dialogConfirm);
  await Promise.resolve();
}

const OK_REPORT = { reportVersion: 1 as const, ok: true, findings: [], ruleSetVersion: 1, registryChecksum: 'reg', evaluatedAt: '2026-10-21T00:00:00.000Z' };

describe('WorkflowStudioEditor — a refused publish lands in Problems (F-08)', () => {
  it('adopts the gate’s findings into the Problems rail and opens it', async () => {
    installFetchMock((call) => {
      if (call.method === 'POST' && call.path.endsWith('/publish')) {
        return Response.json(
          {
            message: 'The workflow graph does not pass the publish gate.',
            findings: [{ ruleId: 'WF-AGENT-1', ruleClass: 'reference', severity: 'ERROR', nodeId: 'n1', message: 'The agent is not published.', code: 'AGENT_REF_MISSING' }],
          },
          { status: 400 },
        );
      }
      return undefined;
    });
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS, { validationReport: OK_REPORT })} etag='"1"' registryNodes={[NOTE]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Publish$/ }));

    expect(await screen.findByText('The agent is not published.')).toBeTruthy();
    expect(inspector.last?.tab).toBe('problems');
    expect(screen.getByText('1 error, 0 warnings')).toBeTruthy();
  });
});

describe('WorkflowStudioEditor — a finding about a link selects the link (F-13)', () => {
  it('selects the edge named by edgeId', async () => {
    installFetchMock();
    const report = {
      ...OK_REPORT,
      ok: false,
      findings: [{ ruleId: 'WF-E-1', ruleClass: 'schema' as const, severity: 'ERROR' as const, nodeId: null, edgeId: 'e1', message: 'This link carries nothing.' }],
    };
    const graph = {
      version: 1,
      nodes: [
        { id: 'n1', type: 'core.note', config: {}, position: { x: 0, y: 0 } },
        { id: 'n2', type: 'core.note', config: {}, position: { x: 200, y: 0 } },
      ],
      edges: [{ id: 'e1', from: 'n1', fromPort: 'next', to: 'n2', toPort: 'after' }],
    } as WorkflowDefinition['graph'];
    renderWithProviders(<WorkflowStudioEditor definition={definition({ graph, validationReport: report })} etag='"1"' registryNodes={[NOTE]} />);

    fireEvent.click(screen.getByRole('button', { name: '1 error, 0 warnings' }));
    fireEvent.click(await screen.findByRole('button', { name: /This link carries nothing/ }));
    await waitFor(() => expect((canvas.last as { selectedEdgeId?: string } | null)?.selectedEdgeId).toBe('e1'));
  });
});

describe('WorkflowStudioEditor — entitlements reach the palette (F-12)', () => {
  it('hands the palette the tenant’s entitled feature keys', async () => {
    installFetchMock((call) =>
      call.path === '/api/hope/tenants/me/entitlements'
        ? Response.json({ gated: true, enforcementEnabled: true, features: { 'workflow.webhook': true, 'workflow.fhir': false } })
        : undefined,
    );
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS)} etag='"1"' registryNodes={[NOTE]} />);
    await waitFor(() => expect(palette.last?.entitledFeatureKeys).toEqual(new Set(['workflow.webhook'])));
  });
});

describe('WorkflowStudioEditor — confirmations are dialogs, not window.confirm (F-30, F-33)', () => {
  function conflictThenFresh() {
    return installFetchMock((call, all) => {
      if (call.method === 'PATCH' && patches(all).length === 1) return Response.json({ message: 'Precondition Failed' }, { status: 412 });
      if (call.method === 'PATCH') return Response.json({ id: 'd-1', version: 4 }, { headers: { etag: '"4"' } });
      if (call.method === 'GET' && /\/admin\/workflow-definitions\/d-1$/.test(call.path)) {
        return Response.json(withSettings(SERVER_SETTINGS, { version: 3 }), { headers: { etag: '"3"' } });
      }
      return undefined;
    });
  }

  it('Reload latest asks in a dialog and reloads only on confirm', async () => {
    const confirm = vi.fn();
    vi.stubGlobal('confirm', confirm);
    const calls = conflictThenFresh();
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS)} etag='"1"' registryNodes={[NOTE]} />);
    moveNode();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: /reload latest/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(calls.some((call) => call.method === 'GET' && /\/d-1$/.test(call.path))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: /discard and reload/i }));
    await waitFor(() => expect(screen.getByText('All changes saved.')).toBeTruthy());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Overwrite anyway asks before replacing the other admin’s version', async () => {
    const calls = conflictThenFresh();
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS)} etag='"1"' registryNodes={[NOTE]} />);
    moveNode();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: /overwrite anyway/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(patches(calls)).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: /overwrite their changes/i }));
    await waitFor(() => expect(patches(calls)).toHaveLength(2));
    expect(patches(calls)[1].headers['if-match']).toBe('"3"');
  });

  it('leaving a dirty buffer asks in a dialog', async () => {
    const confirm = vi.fn();
    vi.stubGlobal('confirm', confirm);
    installFetchMock();
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS)} etag='"1"' registryNodes={[NOTE]} />);
    moveNode();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More workflow actions' }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'New workflow' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: /leave without saving/i }));
    expect(push).toHaveBeenCalledWith('/workflow-studio/new');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('F-28: the footer carries no endpoint strings', () => {
    installFetchMock();
    renderWithProviders(<WorkflowStudioEditor definition={withSettings(LOADED_SETTINGS)} etag='"1"' registryNodes={[NOTE]} />);
    expect(screen.queryByText(/PATCH \/admin/)).toBeNull();
  });
});
