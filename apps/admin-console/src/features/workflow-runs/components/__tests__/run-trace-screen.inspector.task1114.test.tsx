/**
 * TASK-1114 OD-8 / AC-11 / AC-12 — `/workflow-runs/[runId]` adopts the shared Run Inspector,
 * read-only, fed by the screen's ONE protocol-v2 admin trace stream (replayed from `after=0` for a
 * finished run). Graph <-> span selection both ways; with no stream events the existing graph/list
 * view stays (the drawer's `calls[]` is the historical source).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { RunEvent } from '@/shared/sandbox/api/run-protocol';
import type { RunTraceStream } from '@/shared/sandbox/api/use-run-trace-stream';
import type { RunTrace, WorkflowDefinitionSlice, WorkflowRunDetail } from '../../api/types';
import { RunTraceScreen } from '../run-trace-screen';
import { installFetchStub, sessionPayload, type RecordedCall } from './fetch-stub';

const RUN_ID = 'run-1';

const streamState: { current: RunTraceStream } = { current: { status: 'closed', events: [], cursor: 0, error: null, reconnect: () => {} } };
const streamArgs: Array<{ runId: string | null; enabled: boolean | undefined }> = [];

vi.mock('@/shared/sandbox/api/use-run-trace-stream', () => ({
  useRunTraceStream: (runId: string | null, enabled?: boolean) => {
    streamArgs.push({ runId, enabled });
    return streamState.current;
  },
}));

const T0 = Date.parse('2026-08-16T10:00:00.000Z');
const e = (seq: number, ms: number, type: string, data: unknown, nodeId?: string) =>
  ({ seq, runId: RUN_ID, type, ts: new Date(T0 + ms).toISOString(), ...(nodeId ? { nodeId } : {}), data }) as unknown as RunEvent;

const EVENTS: RunEvent[] = [
  e(1, 0, 'run.started', { kind: 'workflow', slug: 'triage', versionNumber: 3 }),
  e(2, 10, 'node.started', { kind: 'noop', label: 'First step', attempt: 1 }, 'n1'),
  e(3, 500, 'node.completed', { status: 'COMPLETED', durationMs: 490 }, 'n1'),
  e(4, 510, 'node.started', { kind: 'passthrough', label: 'Second step', attempt: 1 }, 'n2'),
  e(5, 900, 'node.completed', { status: 'COMPLETED', durationMs: 390 }, 'n2'),
  e(6, 1000, 'run.completed', { status: 'COMPLETED', durationMs: 1000, tokens: { in: 0, out: 0 } }),
];

const TRACE: RunTrace = {
  run: {
    id: 'wr-1',
    tenantId: 'tnt-1',
    workflowVersionId: 'wfv-1',
    workflowSlug: 'triage',
    workflowVersionNumber: 3,
    definitionName: 'Triage Workflow',
    sessionId: 'workflow-interpreter-run-1',
    runId: RUN_ID,
    trigger: 'api invoke',
    status: 'COMPLETED',
    isSandbox: false,
    startedAt: '2026-08-16T10:00:00.000Z',
    endedAt: '2026-08-16T10:00:01.000Z',
    durationMs: 1000,
    nodeCount: 2,
    failedNodeCount: 0,
    degradedNodeCount: 0,
    firstErrorCode: null,
    createdAt: '2026-08-16T10:00:01.000Z',
  },
  nodes: [
    {
      nodeType: 'interpreter.noop',
      nodeId: 'n1',
      order: 0,
      status: 'OK',
      startedAt: '2026-08-16T10:00:00.000Z',
      endedAt: '2026-08-16T10:00:00.500Z',
      durationMs: 500,
      errorCode: null,
      attemptSeqs: [0],
      attemptCount: 1,
      attemptGroupingIsDerived: true,
      calls: [
        { attempt: 1, model: 'model-b', provider: 'lm-studio', outcome: 'ok', latencyMs: 400, requestId: 'req_9', startedAt: '2026-08-16T10:00:00.100Z' },
      ],
    },
    {
      nodeType: 'interpreter.passthrough',
      nodeId: 'n2',
      order: 1,
      status: 'OK',
      startedAt: '2026-08-16T10:00:00.510Z',
      endedAt: '2026-08-16T10:00:00.900Z',
      durationMs: 390,
      errorCode: null,
      attemptSeqs: [1],
      attemptCount: 1,
      attemptGroupingIsDerived: true,
    },
  ],
  stepCount: 2,
  truncated: false,
  tracePruned: false,
};

const DEFINITION: WorkflowDefinitionSlice = {
  id: 'wfv-1',
  slug: 'triage',
  name: 'Triage Workflow',
  versionNumber: 3,
  status: 'PUBLISHED',
  graph: {
    version: 1,
    nodes: [
      { id: 'n1', type: 'interpreter.noop', config: {} },
      { id: 'n2', type: 'interpreter.passthrough', config: {} },
    ],
    edges: [{ id: 'e1', from: 'n1', fromPort: 'out', to: 'n2', toPort: 'in' }],
  },
};

const RUN_DETAIL: WorkflowRunDetail = { ...TRACE.run, cpuSeconds: null };

function stubRoutes() {
  return installFetchStub(({ url, method }: RecordedCall) => {
    if (url === '/api/auth/session') return sessionPayload({});
    if (url.includes('/users/me/settings')) return method === 'GET' ? [] : { ok: true };
    if (url.startsWith(`/api/hope/admin/workflow-runs/${RUN_ID}/trace`)) return TRACE;
    if (url === `/api/hope/admin/workflow-runs/${RUN_ID}`) return RUN_DETAIL;
    if (url.startsWith('/api/hope/admin/workflow-definitions/wfv-1')) return DEFINITION;
    return { success: true };
  });
}

function withEvents(events: RunEvent[], status: RunTraceStream['status'] = 'closed') {
  streamState.current = { status, events, cursor: events.length, error: null, reconnect: () => {} };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove('dark');
  streamArgs.length = 0;
  withEvents([]);
});

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () {
    return { width: 180, height: 80, top: 0, left: 0, right: 180, bottom: 80, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  for (const prop of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight'] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => (prop.endsWith('Width') ? 180 : 80) });
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      queueMicrotask(() => {
        const box = [{ inlineSize: 180, blockSize: 80 }];
        const entry = { target, contentRect: target.getBoundingClientRect(), borderBoxSize: box, contentBoxSize: box } as unknown as ResizeObserverEntry;
        this.callback([entry], this as unknown as ResizeObserver);
      });
    }
    unobserve() {}
    disconnect() {}
  };
});

function treeItem(name: RegExp) {
  return within(screen.getByRole('tree', { name: 'Run spans', hidden: true })).getByRole('treeitem', { name, hidden: true });
}

function canvasNode(id: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);
  if (!node) throw new Error(`canvas node ${id} not rendered`);
  return node;
}

describe('RunTraceScreen — Run Inspector (read-only)', () => {
  it('renders the inspector from the replayed stream events, without Stop or Re-run', async () => {
    stubRoutes();
    withEvents(EVENTS);
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    const inspector = await screen.findByRole('region', { name: 'Run inspector' });
    expect(within(inspector).getByRole('tree', { name: 'Run spans' })).toBeDefined();
    expect(within(inspector).queryByRole('button', { name: /^Stop/ })).toBeNull();
    expect(within(inspector).queryByRole('button', { name: /Re-run/ })).toBeNull();
    // the page keeps its own graph
    expect(await screen.findByRole('group', { name: 'Noop' })).toBeDefined();
  });

  it('opens ONE admin trace stream for the run', async () => {
    stubRoutes();
    withEvents(EVENTS);
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    await screen.findByRole('region', { name: 'Run inspector' });
    expect(new Set(streamArgs.map((call) => call.runId))).toEqual(new Set([RUN_ID]));
  });

  it('selects the node span in the inspector when a graph node is clicked', async () => {
    stubRoutes();
    withEvents(EVENTS);
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    await screen.findByRole('group', { name: 'Passthrough' });
    await waitFor(() => canvasNode('n2'));
    // React Flow attaches its handlers after the first measure pass: retry the click until it lands.
    await waitFor(
      () => {
        fireEvent.click(canvasNode('n2'));
        expect(treeItem(/Second step/).getAttribute('aria-selected')).toBe('true');
      },
      { timeout: 5000 },
    );
    expect(treeItem(/First step/).getAttribute('aria-selected')).toBe('false');
  });

  it('selects the graph node when a span is picked in the inspector', async () => {
    stubRoutes();
    withEvents(EVENTS);
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    await screen.findByRole('group', { name: 'Noop' });
    await waitFor(() => canvasNode('n1'));
    fireEvent.click(await waitFor(() => treeItem(/First step/)));
    await waitFor(() => expect(canvasNode('n1').classList.contains('selected')).toBe(true), { timeout: 5000 });
    expect(canvasNode('n2').classList.contains('selected')).toBe(false);
  });

  it('falls back to the graph view, without an inspector, when the stream has no events', async () => {
    stubRoutes();
    withEvents([], 'error');
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    expect(await screen.findByRole('group', { name: 'Noop' })).toBeDefined();
    expect(screen.queryByRole('region', { name: 'Run inspector' })).toBeNull();
    expect(screen.queryByRole('tree', { name: 'Run spans' })).toBeNull();
  });

  it('shows a skeleton, not a spinner, while the first events are on their way', async () => {
    stubRoutes();
    withEvents([], 'connecting');
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    await screen.findByRole('group', { name: 'Noop' });
    expect(document.querySelector('[data-slot="run-inspector-loading"]')).not.toBeNull();
  });

  it('lists the node calls[] in the drawer of the selected node, with or without the inspector', async () => {
    stubRoutes();
    withEvents([], 'error');
    renderWithProviders(<RunTraceScreen runId={RUN_ID} />, { searchParams: '?view=list' });
    fireEvent.click(await screen.findByRole('button', { name: /Noop/ }));
    const calls = await screen.findByRole('region', { name: 'Model calls' });
    expect(within(calls).getByText('model-b')).toBeDefined();
    expect(within(calls).getByText('req_9')).toBeDefined();
  });

  it('has no axe violations in light and dark', async () => {
    stubRoutes();
    withEvents(EVENTS);
    const { container } = renderWithProviders(<RunTraceScreen runId={RUN_ID} />);
    await screen.findByRole('region', { name: 'Run inspector' });
    await screen.findByRole('group', { name: 'Noop' });
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
