/**
 * TASK-1114 AC-9 / AC-10 / AC-12 — the Workflow Studio debug dock (OD-2).
 *
 * The Composer gets a collapsible, keyboard-resizable bottom dock holding the shared Run Inspector.
 * The editor owns ONE run store (`useTestRun`), so the dock and the Test tab read the same run over
 * ONE trace stream. Selecting a canvas node selects its span and the reverse; the failing node is
 * highlighted on the canvas; Stop / Re-run in the inspector drive the same store (Re-run sends the
 * identical start body).
 *
 * The `@arcaai/ui` canvas is a prop recorder (React Flow cannot run in happy-dom); the trace is a
 * fake `EventSource` emitting protocol-v2 envelopes.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { rememberLatestSandboxRun } from '@/shared/sandbox/api/latest-run';
import { createTestQueryClient } from '@/test/render';
import type { WorkflowDefinition, WorkflowNodeDescriptor } from '../../api/types';
import { WorkflowStudioEditor } from '../workflow-studio-editor';
import { DEBUG_DOCK_STORAGE_KEY } from '../debug-dock';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

interface CanvasNodeProps {
  id: string;
  label: string;
  runState?: string;
}
interface CanvasStubProps {
  nodes: CanvasNodeProps[];
  selectedNodeId?: string | null;
  onSelect?: (nodeId: string | null) => void;
  'aria-label'?: string;
}
const captured: CanvasStubProps[] = [];
vi.mock('@arcaai/ui/components/workflow-canvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arcaai/ui/components/workflow-canvas')>();
  return {
    ...actual,
    WorkflowCanvas: (props: CanvasStubProps) => {
      captured.push(props);
      return (
        <div data-testid="canvas-stub">
          {props.nodes.map((node) => (
            <button key={node.id} type="button" data-run-state={node.runState ?? ''} onClick={() => props.onSelect?.(node.id)}>
              canvas:{node.id}
            </button>
          ))}
        </div>
      );
    },
  };
});
vi.mock('../palette', () => ({ PaletteRail: () => <div data-testid="palette-stub" /> }));
vi.mock('../inspector', () => ({ InspectorPanel: () => <div data-testid="inspector-stub" /> }));
vi.mock('../../lib/ensure-canvas-layout', () => ({ layoutClusteredGraph: async () => null }));
vi.mock('@/shared/auth/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/auth/hooks')>();
  return { ...actual, useSession: () => ({ data: { effectiveTenantId: 'tnt-1', user: { tenantId: 'tnt-1' } } }) };
});
vi.mock('@/shared/sandbox/api/use-sandbox-recording', () => ({
  useSandboxRecording: () => ({ status: 'idle', error: null, sessionId: null, levels: [], degradations: [], start: vi.fn(), stop: vi.fn() }),
}));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
  }
}

let seq = 0;
function emit(type: string, data: Record<string, unknown>, nodeId?: string): void {
  seq += 1;
  const envelope = { seq, runId: 'run-1', type, ts: new Date(Date.parse('2026-10-04T10:00:00.000Z') + seq * 1000).toISOString(), data, ...(nodeId ? { nodeId } : {}) };
  const source = FakeEventSource.instances.at(-1)!;
  act(() => {
    for (const listener of source.listeners.get(type) ?? []) listener({ data: JSON.stringify(envelope) } as MessageEvent);
  });
}

function definition(): WorkflowDefinition {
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
    graph: {
      version: 1,
      nodes: [
        { id: 'n1', type: 'core.note', config: { label: 'Collect' }, position: { x: 10, y: 10 } },
        { id: 'n2', type: 'core.note', config: { label: 'Summarise' }, position: { x: 300, y: 10 } },
      ],
      edges: [],
    },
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
    createdAt: '2026-08-16T10:00:00.000Z',
    updatedAt: '2026-08-16T10:00:00.000Z',
    version: 1,
    tags: [],
  };
}

const NOTE: WorkflowNodeDescriptor = {
  type: 'core.note',
  implemented: true,
  activityName: 'core.note',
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

let runBodies: Array<Record<string, unknown>> = [];
let cancelled = 0;
let ticketStatus = 200;
let ticketRequests = 0;

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});

beforeEach(() => {
  captured.length = 0;
  FakeEventSource.instances = [];
  seq = 0;
  runBodies = [];
  cancelled = 0;
  ticketStatus = 200;
  ticketRequests = 0;
  try {
    window.localStorage.clear();
  } catch {
    // ignore
  }
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      if (method === 'POST' && path === '/api/hope/admin/workflow-definitions/d-1/sandbox-runs') {
        runBodies.push(JSON.parse(String(init?.body)));
        return Response.json({ runId: 'run-1', status: 'started', statusUrl: 'x', streamUrl: 'x' }, { status: 202 });
      }
      if (method === 'POST' && path === '/api/hope/admin/workflow-definitions/d-1/sandbox-runs/run-1/cancel') {
        cancelled += 1;
        return Response.json({ runId: 'run-1', status: 'CANCELED' });
      }
      if (method === 'POST' && path === '/api/auth/stream-ticket') {
        ticketRequests += 1;
        if (ticketStatus !== 200) return Response.json({ message: 'Forbidden' }, { status: ticketStatus });
        return Response.json({ ticket: 'tkt', expiresAt: Date.now() + 30_000, scope: 'x' });
      }
      if (path.endsWith('/prompt-bindings')) return Response.json([]);
      if (path === '/api/hope/admin/workflow-runs') return Response.json({ data: [], nextCursor: null, hasMore: false, limit: 10 });
      if (path === '/api/hope/admin/workflow-test-fixtures') return Response.json({ data: [], count: 0, limit: 100, page: 1 });
      return Response.json([]);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.classList.remove('dark');
});

/** Mounts the editor; `resumeRunId` seeds the definition's latest run so the store resumes it (no start needed). */
function mount({ resumeRunId, searchParams = '' }: { resumeRunId?: string; searchParams?: string } = {}) {
  const queryClient = createTestQueryClient();
  if (resumeRunId) rememberLatestSandboxRun(queryClient, 'd-1', { runId: resumeRunId, nodes: {} });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NuqsTestingAdapter searchParams={searchParams}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NuqsTestingAdapter>
    );
  }
  const view = render(<WorkflowStudioEditor definition={definition()} etag='"1"' registryNodes={[NOTE]} />, { wrapper: Wrapper });
  return { ...view, queryClient };
}

const dockToggle = () => screen.getByRole('button', { name: /Debug console/ });
const dock = () => document.querySelector('[data-slot="workflow-debug-dock"]') as HTMLElement;
const resizer = () => screen.getByRole('separator', { name: 'Resize the debug console' });
const composerCanvas = () => captured.filter((props) => props['aria-label'] === 'Discharge Summary graph').at(-1)!;

function playStarted() {
  emit('run.started', { kind: 'workflow', slug: 'discharge_summary', versionNumber: 1 });
  emit('node.started', { kind: 'core.note', label: 'Collect', attempt: 1 }, 'n1');
  emit('node.completed', { status: 'COMPLETED', durationMs: 900 }, 'n1');
  emit('node.started', { kind: 'core.note', label: 'Summarise', attempt: 1 }, 'n2');
}

function treeItem(name: RegExp) {
  return within(within(dock()).getByRole('tree', { name: 'Run spans' })).getByRole('treeitem', { name });
}

describe('Workflow Studio debug dock — open, collapse, height', () => {
  it('is collapsed until a run exists, opens and collapses from its toggle', () => {
    mount();
    expect(dockToggle().getAttribute('aria-expanded')).toBe('false');
    expect(within(dock()).queryByRole('region', { name: 'Run inspector' })).toBeNull();
    fireEvent.click(dockToggle());
    expect(dockToggle().getAttribute('aria-expanded')).toBe('true');
    expect(within(dock()).getByText('Run a test to see its trace')).toBeTruthy();
    fireEvent.click(dockToggle());
    expect(dockToggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('resizes from the keyboard and persists the height and open state per viewer', () => {
    const first = mount();
    fireEvent.click(dockToggle());
    const before = Number(resizer().getAttribute('aria-valuenow'));
    fireEvent.keyDown(resizer(), { key: 'ArrowUp' });
    fireEvent.keyDown(resizer(), { key: 'ArrowUp' });
    const after = Number(resizer().getAttribute('aria-valuenow'));
    expect(after).toBeGreaterThan(before);
    expect(dock().querySelector<HTMLElement>('[data-slot="debug-dock-body"]')!.style.height).toBe(`${after}px`);
    fireEvent.keyDown(resizer(), { key: 'Home' });
    expect(Number(resizer().getAttribute('aria-valuenow'))).toBe(Number(resizer().getAttribute('aria-valuemin')));
    fireEvent.keyDown(resizer(), { key: 'ArrowUp' });
    const stored = Number(resizer().getAttribute('aria-valuenow'));
    expect(JSON.parse(window.localStorage.getItem(DEBUG_DOCK_STORAGE_KEY) ?? '{}')).toMatchObject({ open: true, height: stored });

    first.unmount();
    mount();
    expect(dockToggle().getAttribute('aria-expanded')).toBe('true');
    expect(Number(resizer().getAttribute('aria-valuenow'))).toBe(stored);
  });

  it('renders and works when browser storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    mount();
    fireEvent.click(dockToggle());
    fireEvent.keyDown(resizer(), { key: 'ArrowUp' });
    expect(within(dock()).getByText('Run a test to see its trace')).toBeTruthy();
  });
});

describe('Workflow Studio debug dock — one run store', () => {
  it('opens when a test starts from the Test tab, and the dock follows the SAME stream (one EventSource)', async () => {
    mount({ searchParams: '?tab=test' });
    fireEvent.click(await screen.findByRole('button', { name: 'Run test' }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    playStarted();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Composer' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Composer' }));
    await waitFor(() => expect(dockToggle().getAttribute('aria-expanded')).toBe('true'));
    expect(within(dock()).getByRole('region', { name: 'Run summary' })).toBeTruthy();
    expect(treeItem(/Summarise/)).toBeTruthy();
    // The Test tab's inspector and the dock read one stream.
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="run-inspector"]').length).toBe(2);
  });

  it('highlights the failing node on the canvas', async () => {
    mount({ resumeRunId: 'run-1' });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    playStarted();
    expect(composerCanvas().nodes.find((node) => node.id === 'n2')?.runState).toBe('running');
    emit('node.failed', { durationMs: 10, error: { code: 'NODE_FAILED', message: 'Boom' } }, 'n2');
    emit('run.failed', { status: 'FAILED', durationMs: 4000, error: { code: 'NODE_FAILED', message: 'Boom' } });
    expect(composerCanvas().nodes.find((node) => node.id === 'n2')?.runState).toBe('failed');
    expect(composerCanvas().nodes.find((node) => node.id === 'n1')?.runState).toBe('ok');
  });
});

describe('Workflow Studio debug dock — canvas ↔ span sync', () => {
  it('selecting a canvas node selects its span, and selecting a span selects its node', async () => {
    mount({ resumeRunId: 'run-1' });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    playStarted();
    fireEvent.click(dockToggle());

    fireEvent.click(screen.getByRole('button', { name: 'canvas:n1' }));
    expect(treeItem(/Collect/).getAttribute('aria-selected')).toBe('true');
    expect(treeItem(/Summarise/).getAttribute('aria-selected')).toBe('false');

    fireEvent.click(treeItem(/Summarise/));
    expect(composerCanvas().selectedNodeId).toBe('n2');
    expect(treeItem(/Summarise/).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Workflow Studio debug dock — Stop and Re-run', () => {
  it('Stop cancels the live run through the shared store', async () => {
    mount({ resumeRunId: 'run-1' });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    playStarted();
    fireEvent.click(dockToggle());
    fireEvent.click(within(dock()).getByRole('button', { name: /^Stop/ }));
    await waitFor(() => expect(cancelled).toBe(1));
  });

  it('Re-run starts the run again with the identical start body', async () => {
    mount({ searchParams: '?tab=test' });
    fireEvent.click(await screen.findByRole('button', { name: 'Run test' }));
    await waitFor(() => expect(runBodies).toHaveLength(1));
    playStarted();
    emit('node.completed', { status: 'COMPLETED', durationMs: 900 }, 'n2');
    emit('run.completed', { status: 'COMPLETED', durationMs: 4000 });

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Composer' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Composer' }));
    fireEvent.click(await within(dock()).findByRole('button', { name: /Re-run/ }));
    await waitFor(() => expect(runBodies).toHaveLength(2));
    expect(runBodies[1]).toEqual(runBodies[0]);
  });

  it('offers no Re-run for a resumed run whose inputs this session never sent', async () => {
    mount({ resumeRunId: 'run-1' });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    playStarted();
    emit('node.completed', { status: 'COMPLETED', durationMs: 900 }, 'n2');
    emit('run.completed', { status: 'COMPLETED', durationMs: 4000 });
    fireEvent.click(dockToggle());
    expect(within(dock()).queryByRole('button', { name: /Re-run/ })).toBeNull();
  });
});

describe('Workflow Studio debug dock — a trace that cannot open (review U-6)', () => {
  it('says the live trace is unavailable, with Retry, instead of the empty state alone', async () => {
    ticketStatus = 403;
    const { container } = mount({ resumeRunId: 'run-1' });
    await waitFor(() => expect(ticketRequests).toBe(1));
    fireEvent.click(dockToggle());
    const alert = await within(dock()).findByRole('alert');
    expect(within(alert).getByText(/live trace is unavailable/i)).toBeTruthy();
    expect(within(alert).getByText(/do not have access/)).toBeTruthy();
    const target = container.querySelector('[data-slot="workflow-debug-dock"]') as HTMLElement;
    expect(await axe(target)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(target)).toHaveNoViolations();
    ticketStatus = 200;
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(ticketRequests).toBe(2));
    await waitFor(() => expect(within(dock()).queryByRole('alert')).toBeNull());
  });
});

describe('Workflow Studio debug dock — a11y', () => {
  it('has no axe violations with a run in the dock, in light and dark', async () => {
    const { container } = mount({ resumeRunId: 'run-1' });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    playStarted();
    fireEvent.click(dockToggle());
    const target = container.querySelector('[data-slot="workflow-debug-dock"]') as HTMLElement;
    expect(await axe(target)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(target)).toHaveNoViolations();
  });
});
