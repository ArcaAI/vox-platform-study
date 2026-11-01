/**
 * TASK-1036 §10.2 — the Studio Test tab: the owner's debugging surface. "Show the flow, the active
 * node, all execution context and consultation data, all events."
 *
 * The `@arcaai/ui` canvas is a prop recorder (React Flow cannot run in happy-dom): what is under
 * test is what the Test tab HANDS the composer canvas (run states, run warnings) and what the rest
 * of the surface shows as the admin trace streams in. The trace is a fake `EventSource` emitting
 * protocol-v2 envelopes; the recorder hook is replaced (its own suite covers the audio path).
 *
 * TASK-1114 OD-2 — the Step and Events panels were replaced by the shared Run Inspector (span tree,
 * span detail, log console). The cases that read those panels now read the inspector: the empty /
 * waiting states, step selection (canvas ↔ span), the event log and its search, the frozen view.
 * Click-an-event time travel went with the Events panel; Freeze view / Step / Play still move the
 * one cursor, and the inspector follows it.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { GraphStoreProvider, useGraphStoreApi } from '../../../store';
import type { GraphStoreEdge, GraphStoreNode } from '../../../store/types';
import { REGISTRY } from '../../../lib/__tests__/registry-fixture';
import { TestTab, useNodeLastRuns } from '../test-tab';

type CanvasProps = {
  nodes: Array<{ id: string; label: string; runState?: string; runDurationMs?: number; runWarnings?: number; problem?: { severity: string; messages: string[] } }>;
  edges: Array<{ id: string; runState?: string }>;
  onSelect?: (nodeId: string | null) => void;
};
const captured: CanvasProps[] = [];
vi.mock('@arcaai/ui/components/workflow-canvas', () => ({
  WorkflowCanvas: (props: CanvasProps) => {
    captured.push(props);
    return (
      <div data-testid="canvas">
        {props.nodes.map((node) => (
          <button key={node.id} type="button" data-run-state={node.runState ?? ''} onClick={() => props.onSelect?.(node.id)}>
            canvas:{node.label}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock('../../../api/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/hooks')>();
  return {
    ...actual,
    useAgentOptions: () => ({
      data: [
        { slug: 'asr', name: 'ASR', task: 'SPEECH_TO_TEXT', versionNumber: 3 },
        { slug: 'writer', name: 'Writer', task: 'TEXT_GENERATION', versionNumber: 4 },
      ],
    }),
    useWorkflowNodeRegistry: () => ({ data: { nodes: [...REGISTRY.values()], registryChecksum: 'x' }, isLoading: false }),
  };
});

vi.mock('@/shared/auth/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/auth/hooks')>();
  return { ...actual, useSession: () => ({ data: { effectiveTenantId: 't-1', user: { tenantId: 't-1' } } }) };
});

const recorder = {
  status: 'idle' as 'idle' | 'starting' | 'recording' | 'stopping' | 'error',
  error: null as string | null,
  sessionId: null as string | null,
  levels: [] as number[],
  degradations: [] as { key: string; label: string; detail?: string }[],
  start: vi.fn(async () => 'stt-9'),
  stop: vi.fn(async () => {}),
};
vi.mock('@/shared/sandbox/api/use-sandbox-recording', () => ({ useSandboxRecording: () => recorder }));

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
function emit(type: string, data: Record<string, unknown>, nodeId?: string, atMs = seq * 1000): void {
  seq += 1;
  const envelope = { seq, runId: 'run-1', type, ts: new Date(Date.parse('2026-10-04T10:00:00.000Z') + atMs).toISOString(), data, ...(nodeId ? { nodeId } : {}) };
  const source = FakeEventSource.instances.at(-1)!;
  act(() => {
    for (const listener of source.listeners.get(type) ?? []) listener({ data: JSON.stringify(envelope) } as MessageEvent);
  });
}

let runBodies: Array<Record<string, unknown>> = [];
let cancelled = 0;
/** TASK-1036 F2 — what the fake `POST /api/hope/media` saw, and how it answers (a test may flip `mediaStatus`). */
let mediaUploads: Array<{ name: string; type: string; size: number }> = [];
let mediaStatus = 201;

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});

beforeEach(() => {
  captured.length = 0;
  FakeEventSource.instances = [];
  seq = 0;
  runBodies = [];
  cancelled = 0;
  mediaUploads = [];
  mediaStatus = 201;
  recorder.status = 'idle';
  recorder.sessionId = null;
  recorder.levels = [];
  recorder.start.mockClear();
  recorder.stop.mockClear();
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      if (method === 'POST' && path === '/api/hope/admin/workflow-definitions/def-1/sandbox-runs') {
        runBodies.push(JSON.parse(String(init?.body)));
        return Response.json({ runId: 'run-1', status: 'started', statusUrl: 'x', streamUrl: 'x' }, { status: 202 });
      }
      if (method === 'POST' && path === '/api/hope/admin/workflow-definitions/def-1/sandbox-runs/run-1/cancel') {
        cancelled += 1;
        return Response.json({ runId: 'run-1', status: 'CANCELED' });
      }
      if (method === 'POST' && path === '/api/hope/media') {
        const file = (init?.body as FormData).get('file') as File;
        mediaUploads.push({ name: file.name, type: file.type, size: file.size });
        if (mediaStatus !== 201) return Response.json({ message: 'File type not allowed.' }, { status: mediaStatus });
        return Response.json({ mediaId: `m-${mediaUploads.length}`, mime: file.type, sizeBytes: file.size, sha256: 'abc' }, { status: 201 });
      }
      if (method === 'POST' && path === '/api/auth/stream-ticket') return Response.json({ ticket: 'tkt', expiresAt: Date.now() + 30_000, scope: 'x' });
      return Response.json([]);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function node(id: string, type: string, config: Record<string, unknown> = {}): GraphStoreNode {
  return { id, type, position: { x: 0, y: 0 }, safetyClasses: [], config };
}

const NODES = [
  node('t', 'core.trigger', { label: 'Start' }),
  node('asr1', 'core.agent', { agentRef: { slug: 'asr', versionNumber: 3 }, label: 'Transcribe' }),
  node('w', 'core.agent', { agentRef: { slug: 'writer', versionNumber: 4 }, label: 'Draft note', inputs: { message: { from: 'nodes.asr1.outputs.transcript' } } }),
];
const EDGES: GraphStoreEdge[] = [
  { id: 'e1', source: 't', sourceHandle: 'next', target: 'asr1', targetHandle: 'after' },
  { id: 'e2', source: 'asr1', sourceHandle: 'next', target: 'w', targetHandle: 'after' },
];
const DEFAULT_IO = {
  kinds: [
    { key: 'message', label: 'Message', primitive: 'TEXT', phiClass: 'PHI' },
    { key: 'documents', label: 'Documents', primitive: 'DOCUMENT', constraints: { mimeTypes: ['application/pdf'] } },
  ],
};

const holder: { api: ReturnType<typeof useGraphStoreApi> | null } = { api: null };
function Capture({ children }: { children: ReactNode }) {
  const api = useGraphStoreApi();
  useEffect(() => {
    holder.api = api;
  }, [api]);
  return <>{children}</>;
}

const lastRuns: Array<ReturnType<typeof useNodeLastRuns>> = [];
function LastRunProbe() {
  lastRuns.push(useNodeLastRuns('def-1'));
  return null;
}

function mount() {
  const view = renderWithProviders(
    <GraphStoreProvider>
      <Capture>
        <TestTab definitionId="def-1" />
        <LastRunProbe />
      </Capture>
    </GraphStoreProvider>,
  );
  act(() => holder.api?.getState().hydrate(NODES, EDGES, { connections: ['api'], sources: [], contextSchema: { inline: DEFAULT_IO } }));
  // TASK-1080 F-18 — PHI is hidden by default; these cases read the values, so they show them.
  act(() => holder.api?.getState().setHidePhi(false));
  return view;
}

const latestCanvas = () => captured.at(-1)!;
const inspectorEmpty = () => screen.queryByText('Run a test to see its trace');
const inspectorLoading = () => document.querySelector('[data-slot="run-inspector-loading"]');
const spanTree = () => screen.getByRole('tree', { name: 'Run spans' });
const logRows = () => within(screen.getByRole('region', { name: 'Log events' })).queryAllByRole('button');
const statusBar = () => document.querySelector('[data-slot="test-status-bar"]') as HTMLElement;
const canvasNode = (id: string) => latestCanvas().nodes.find((candidate) => candidate.id === id);

async function startRun(message = 'Chest pain since Tuesday.') {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: message } });
  fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
  await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
}

function playScenario() {
  emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
  emit('input.validated', { valid: true, problems: [], schema: { slug: 'default_io', versionNumber: 2 } });
  emit('node.started', { kind: 'core.agent', label: 'Transcribe', attempt: 1 }, 'asr1');
  emit('transcript.final', { text: 'Chest pain since Tuesday.' }, 'asr1');
  emit('node.completed', { status: 'COMPLETED', durationMs: 1200 }, 'asr1');
  emit('output.data', { field: 'transcript', value: 'Chest pain since Tuesday.', visibility: 'admin' }, 'asr1');
  emit('node.started', { kind: 'core.agent', label: 'Draft note', attempt: 1 }, 'w');
  emit(
    'data.bound',
    {
      inputs: [
        { input: 'message', source: { kind: 'from', path: 'nodes.asr1.outputs.transcript' }, value: 'Chest pain since Tuesday.', phiClass: 'PHI' },
        { input: 'history', source: { kind: 'from', path: 'consultation.history' }, empty: true },
      ],
    },
    'w',
  );
  emit('binding.warning', { input: 'history', code: 'OPTIONAL_EMPTY', message: 'Rendered empty.' }, 'w');
  emit('consultation.read', { consultationId: 'c-1', snapshot: 'node-start', fields: [{ path: 'consultation.patient.age', phiClass: 'PHI', value: 54 }] }, 'w');
  emit('model.request', { provider: 'lmstudio', model: 'gemma', attempt: 1, fallback: false, stream: true }, 'w');
  emit('output.text.delta', { field: 'text', text: 'S: chest pain.' }, 'w');
}

function finishScenario() {
  emit('node.completed', { status: 'COMPLETED', durationMs: 3400, tokens: { in: 300, out: 40 } }, 'w');
  emit('output.data', { field: 'text', value: 'S: chest pain.', visibility: 'admin' }, 'w');
  emit('run.completed', { status: 'COMPLETED', durationMs: 5000, tokens: { in: 300, out: 40 } });
}

describe('TestTab — before a run', () => {
  it('shows the flow, only the inputs this workflow can use (each with its reason), and the empty states', async () => {
    mount();
    expect(screen.getByRole('heading', { name: 'Flow' })).toBeTruthy();
    expect(latestCanvas().nodes.map((candidate) => candidate.runState)).toEqual([undefined, undefined, undefined]);
    expect(screen.getByText('Shown because the Input shape accepts a message.')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Record from the microphone' })).toBeTruthy();
    expect(screen.getByText('Shown because “Transcribe” is a speech-to-text step.')).toBeTruthy();
    const attach = screen.getByRole('button', { name: 'Attach files' });
    expect(attach.hasAttribute('disabled')).toBe(false);
    expect(screen.getByText(/Shown because the Input shape accepts Documents/)).toBeTruthy();
    expect(inspectorEmpty()).toBeTruthy();
    expect(within(statusBar()).getByText('Not started')).toBeTruthy();
  });

  it('has no axe violations', async () => {
    const { container } = mount();
    expect(await axe(container)).toHaveNoViolations();
  });
});

function pdf(name = 'discharge.pdf', size = 2048): File {
  return new File([new Uint8Array(size)], name, { type: 'application/pdf' });
}
const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;
function attach(...files: File[]) {
  fireEvent.change(fileInput(), { target: { files } });
}

describe('TestTab — Attach (F2)', () => {
  it('uploads a chosen file through POST /media, shows a chip with name and size, and sends its mediaId with the run', async () => {
    mount();
    attach(pdf('discharge.pdf', 2048));
    const chip = await screen.findByRole('listitem', { name: /discharge\.pdf/ });
    await waitFor(() => expect(within(chip).queryByText('Uploading…')).toBeNull());
    expect(within(chip).getByText('discharge.pdf')).toBeTruthy();
    expect(within(chip).getByText('2 KB')).toBeTruthy();
    expect(mediaUploads).toEqual([{ name: 'discharge.pdf', type: 'application/pdf', size: 2048 }]);

    await startRun();
    expect(runBodies).toEqual([{ input: { message: 'Chest pain since Tuesday.' }, attachments: [{ mediaId: 'm-1' }] }]);
  });

  it('removes a chip, and the run no longer carries that file', async () => {
    mount();
    attach(pdf('a.pdf'), pdf('b.pdf'));
    await screen.findByRole('listitem', { name: /b\.pdf/ });
    await waitFor(() => expect(mediaUploads).toHaveLength(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove a.pdf' }));
    expect(screen.queryByRole('listitem', { name: /a\.pdf/ })).toBeNull();

    await startRun();
    expect(runBodies[0]?.attachments).toEqual([{ mediaId: 'm-2' }]);
  });

  it('refuses a file type the Input shape does not accept, without uploading it', async () => {
    mount();
    attach(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    const chip = await screen.findByRole('listitem', { name: /notes\.txt/ });
    expect(within(chip).getByText(/not an accepted type/i)).toBeTruthy();
    expect(mediaUploads).toHaveLength(0);
    await startRun();
    expect(runBodies[0]).not.toHaveProperty('attachments');
  });

  it('shows the gateway’s reason when an upload fails, and leaves that file out of the run', async () => {
    mediaStatus = 415;
    mount();
    attach(pdf('scan.pdf'));
    const chip = await screen.findByRole('listitem', { name: /scan\.pdf/ });
    await waitFor(() => expect(within(chip).getByText('File type not allowed.')).toBeTruthy());
    await startRun();
    expect(runBodies[0]).not.toHaveProperty('attachments');
  });

  it('holds Run while a file is still uploading, saying why', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input), 'http://test.local').pathname === '/api/hope/media') await gate;
      return real(input, init);
    }));
    mount();
    attach(pdf());
    expect((await screen.findByRole('button', { name: 'Run test' })).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/waiting for the attachments to finish uploading/i)).toBeTruthy();
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run test' }).hasAttribute('disabled')).toBe(false));
  });

  it('has no axe violations with chips on screen', async () => {
    const { container } = mount();
    attach(pdf());
    await screen.findByRole('listitem', { name: /discharge\.pdf/ });
    await waitFor(() => expect(mediaUploads).toHaveLength(1));
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('TestTab — a live run', () => {
  it('starts the sandbox run with the typed message and follows the admin trace', async () => {
    mount();
    await startRun();
    expect(runBodies).toEqual([{ input: { message: 'Chest pain since Tuesday.' } }]);
    const url = new URL(FakeEventSource.instances[0]!.url);
    expect(url.pathname).toBe('/api/v1/admin/workflow-runs/run-1/trace/stream');
    expect(url.searchParams.get('protocol')).toBe('2');
    // Started, nothing streamed yet: the inspector's skeleton, not its "run a test" empty state.
    expect(inspectorLoading()).toBeTruthy();
    expect(inspectorEmpty()).toBeNull();
    expect(within(statusBar()).getByText('Starting…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop run' })).toBeTruthy();

    playScenario();
    expect(inspectorLoading()).toBeNull();
    expect(canvasNode('t')?.runState).toBe('pending');
    expect(canvasNode('asr1')).toMatchObject({ runState: 'ok', runDurationMs: 1200 });
    expect(canvasNode('w')?.runState).toBe('running');
    expect(canvasNode('w')?.problem?.messages.join(' ')).toMatch(/This run: 1 warning/);
    // F2: the canvas owns the run overlay — warning count on the node, run state on the links.
    expect(canvasNode('w')?.runWarnings).toBe(1);
    expect(latestCanvas().edges.map((edge) => [edge.id, edge.runState])).toEqual([['e1', undefined], ['e2', 'active']]);
    expect(within(statusBar()).getByText('Running')).toBeTruthy();
    expect(within(statusBar()).getByText('run-1')).toBeTruthy();
  });

  it('shows every step the run touched as a span, and a canvas click selects that step’s span', async () => {
    mount();
    await startRun();
    playScenario();
    expect(within(spanTree()).getByRole('treeitem', { name: /Transcribe/ })).toBeTruthy();
    expect(within(spanTree()).getByRole('treeitem', { name: /Draft note/ })).toBeTruthy();

    // Clicking a step on the flow selects its span (TASK-1114 AC-9 canvas ↔ span).
    fireEvent.click(screen.getByRole('button', { name: 'canvas:Transcribe' }));
    expect(within(spanTree()).getByRole('treeitem', { name: /Transcribe/ }).getAttribute('aria-selected')).toBe('true');
    // …and selecting a span selects its step on the flow.
    fireEvent.click(within(spanTree()).getByRole('treeitem', { name: /Draft note/ }));
    expect(holder.api?.getState().selectedNodeId).toBe('w');
  });

  it('lists the run’s events in the inspector log, and searches them', async () => {
    mount();
    await startRun();
    playScenario();
    const all = logRows().length;
    expect(all).toBeGreaterThan(1);
    fireEvent.change(screen.getByLabelText('Search events'), { target: { value: 'gemma' } });
    expect(logRows().length).toBeGreaterThanOrEqual(1);
    expect(logRows().length).toBeLessThan(all);
  });

  it('freezes the view: flow and inspector hold that moment until Back to live', async () => {
    mount();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    emit('node.started', { kind: 'core.agent', label: 'Transcribe', attempt: 1 }, 'asr1');
    fireEvent.click(screen.getByRole('button', { name: 'Freeze view' }));
    emit('node.completed', { status: 'COMPLETED', durationMs: 1200 }, 'asr1');
    emit('node.started', { kind: 'core.agent', label: 'Draft note', attempt: 1 }, 'w');
    expect(screen.getByText(/Showing the state at event #2/)).toBeTruthy();
    expect(canvasNode('asr1')?.runState).toBe('running');
    expect(within(spanTree()).queryByRole('treeitem', { name: /Draft note/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back to live' }));
    expect(screen.queryByText(/Showing the state at event #2/)).toBeNull();
    expect(canvasNode('w')?.runState).toBe('running');
    expect(within(spanTree()).getByRole('treeitem', { name: /Draft note/ })).toBeTruthy();
  });

  it('pauses the view and steps through events one at a time', async () => {
    mount();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Freeze view' }));
    emit('node.started', { kind: 'core.agent', label: 'Transcribe', attempt: 1 }, 'asr1');
    expect(canvasNode('asr1')?.runState).toBe('pending');
    fireEvent.click(screen.getByRole('button', { name: 'Step' }));
    expect(canvasNode('asr1')?.runState).toBe('running');
  });

  it('shows the execution context: session items, consultation fields with who read them, and run variables', async () => {
    mount();
    await startRun();
    playScenario();
    const context = screen.getByRole('region', { name: /Execution context/ });
    expect(within(context).getByText('Chest pain since Tuesday.')).toBeTruthy();
    expect(within(context).getByText('AI')).toBeTruthy();

    fireEvent.mouseDown(within(context).getByRole('tab', { name: 'Consultation' }));
    fireEvent.click(within(context).getByRole('tab', { name: 'Consultation' }));
    await waitFor(() => expect(within(context).getByText('consultation.patient.age')).toBeTruthy());
    expect(within(context).getByText(/read by Draft note at \+/)).toBeTruthy();
    expect(within(context).getByText('54')).toBeTruthy();
  });

  it('hides PHI values in one click', async () => {
    mount();
    await startRun();
    playScenario();
    expect(screen.getByText(/Viewing PHI is logged/)).toBeTruthy();
    const context = () => screen.getByRole('region', { name: /Execution context/ });
    expect(within(context()).getByText('Chest pain since Tuesday.')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Hide PHI' }));
    expect(within(context()).queryByText('Chest pain since Tuesday.')).toBeNull();
    expect(within(context()).getAllByText('•••').length).toBeGreaterThan(0);
  });

  it('remembers the completed run for the inspector’s Last run tab', async () => {
    mount();
    await startRun();
    playScenario();
    finishScenario();
    expect(within(statusBar()).getByText('Completed')).toBeTruthy();
    expect(within(statusBar()).getByText(/300 in · 40 out/)).toBeTruthy();
    await waitFor(() => expect(lastRuns.at(-1)?.w).toMatchObject({ status: 'SUCCEEDED', durationMs: 3400, outputs: { text: 'S: chest pain.' } }));
    expect(lastRuns.at(-1)?.w?.inputs).toEqual({ message: 'Chest pain since Tuesday.', history: '' });
  });

  it('stops a live run and resets the surface', async () => {
    mount();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    await waitFor(() => expect(cancelled).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    // TASK-1080 F-15 — still running until the stop lands, so Reset asks first.
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop and reset' }));
    await waitFor(() => expect(inspectorEmpty()).toBeTruthy());
  });
});

describe('TestTab — remount', () => {
  it('resumes the definition’s latest run from the query cache (memory only), replaying its trace from the start', async () => {
    const tree = (showTab: boolean) => (
      <GraphStoreProvider>
        <Capture>{showTab ? <TestTab definitionId="def-1" /> : null}</Capture>
      </GraphStoreProvider>
    );
    const view = renderWithProviders(tree(true));
    act(() => holder.api?.getState().hydrate(NODES, EDGES, { connections: ['api'], sources: [], contextSchema: { inline: DEFAULT_IO } }));
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    view.rerender(tree(false));
    view.rerender(tree(true));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    const url = new URL(FakeEventSource.instances[1]!.url);
    expect(url.pathname).toBe('/api/v1/admin/workflow-runs/run-1/trace/stream');
    expect(url.searchParams.get('after')).toBe('0');
    expect(window.localStorage.length).toBe(0);
  });
});

describe('TestTab — recording', () => {
  it('opens the recording session first and binds the run to it', async () => {
    mount();
    fireEvent.click(screen.getByRole('switch', { name: 'Record from the microphone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    await waitFor(() => expect(runBodies).toHaveLength(1));
    expect(recorder.start).toHaveBeenCalledWith({ agentSlug: 'asr', tenantId: 't-1' });
    expect(runBodies[0]).toEqual({ recording: { sttSessionId: 'stt-9' } });
  });
});

describe('TestTab — E4b: time-travel visibility and announcements', () => {
  it('keeps the Flow column sticky at xl, so the time-travelled flow stays beside the playback controls', async () => {
    mount();
    const column = document.querySelector('[data-slot="test-flow-column"]') as HTMLElement;
    expect(column).toBeTruthy();
    expect(column.className).toContain('xl:sticky');
    expect(column.className).toContain('xl:top-0');
    expect(within(column).getByRole('heading', { name: 'Flow' })).toBeTruthy();
  });

  it('puts Back to live in the sticky status bar while time-travelling, and returns to live from there', async () => {
    mount();
    await startRun();
    playScenario();
    expect(within(statusBar()).queryByRole('button', { name: 'Back to live' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Freeze view' }));

    const back = within(statusBar()).getByRole('button', { name: 'Back to live' });
    expect(within(statusBar()).getByText(/event #12/i)).toBeTruthy();
    fireEvent.click(back);
    expect(canvasNode('w')?.runState).toBe('running');
    expect(within(statusBar()).queryByRole('button', { name: 'Back to live' })).toBeNull();
  });

  it('announces run status changes through a polite live region', async () => {
    mount();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    const region = within(statusBar()).getByText(/Run status: Running/);
    expect(region.getAttribute('role')).toBe('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
  });

  it('announces an attachment refusal and an upload failure through a polite live region', async () => {
    mount();
    attach(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    await screen.findByRole('listitem', { name: /notes\.txt/ });
    const announcer = () => document.querySelector('[data-slot="attachment-announcer"]') as HTMLElement;
    expect(announcer().getAttribute('aria-live')).toBe('polite');
    expect(announcer().getAttribute('role')).toBe('status');
    expect(announcer().textContent).toMatch(/notes\.txt: not an accepted type/i);

    mediaStatus = 415;
    attach(pdf('scan.pdf'));
    await waitFor(() => expect(announcer().textContent).toMatch(/scan\.pdf: File type not allowed\./));
  });
});

describe('TestTab — TASK-1080 (lane C3a)', () => {
  const REVIEW_NODES = [...NODES, node('rev', 'core.humanReview', { label: 'Clinician check', instructions: 'Read the draft.' })];

  function mountWithSlug() {
    renderWithProviders(
      <GraphStoreProvider>
        <Capture>
          <TestTab definitionId="def-1" slug="scribe" />
        </Capture>
      </GraphStoreProvider>,
    );
    act(() => holder.api?.getState().hydrate(REVIEW_NODES, EDGES, { connections: ['api'], sources: [], contextSchema: { inline: DEFAULT_IO } }));
  }

  it('F-01: a run parked on a Human-review step shows "Waiting for review"', async () => {
    mountWithSlug();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    expect(screen.queryByRole('region', { name: /waiting for review/i })).toBeNull();
    emit('node.started', { kind: 'core.humanReview', label: 'Clinician check', attempt: 1 }, 'rev');
    expect(screen.getByRole('region', { name: /waiting for review/i })).toBeTruthy();
    emit('node.completed', { status: 'COMPLETED', durationMs: 10 }, 'rev');
    expect(screen.queryByRole('region', { name: /waiting for review/i })).toBeNull();
  });

  /** Wrap the suite's fetch stub: answer a few extra routes, fall through to it otherwise. */
  function extendFetch(extra: (path: string, method: string, init?: RequestInit) => Response | undefined) {
    const base = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input), 'http://test.local').pathname;
        return extra(path, init?.method ?? 'GET', init) ?? base(input, init);
      }),
    );
  }

  it('F-06: opens a recent test run of this workflow and replays its trace from the start', async () => {
    extendFetch((path) =>
      path === '/api/hope/admin/workflow-runs'
        ? Response.json({
            data: [
              { runId: 'run-0', status: 'COMPLETED', isSandbox: true, startedAt: '2026-10-21T09:00:00.000Z', endedAt: '2026-10-21T09:00:05.000Z', workflowVersionNumber: 3, trigger: 'workbench sandbox' },
              { runId: 'live-1', status: 'COMPLETED', isSandbox: false, startedAt: '2026-10-21T08:00:00.000Z', endedAt: null, workflowVersionNumber: 3, trigger: 'api invoke' },
            ],
            nextCursor: null,
            hasMore: false,
            limit: 10,
          })
        : undefined,
    );
    mountWithSlug();
    fireEvent.pointerDown(await screen.findByRole('button', { name: /recent test runs/i }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    const items = await screen.findAllByRole('menuitem');
    expect(items).toHaveLength(1);
    fireEvent.click(items[0]!);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const url = new URL(FakeEventSource.instances[0]!.url);
    expect(url.pathname).toBe('/api/v1/admin/workflow-runs/run-0/trace/stream');
    expect(url.searchParams.get('after')).toBe('0');
  });

  it('F-06: runs a saved fixture instead of the typed input', async () => {
    extendFetch((path) =>
      path === '/api/hope/admin/workflow-test-fixtures'
        ? Response.json({ data: [{ id: 'fx-1', name: 'Chest pain visit', workflowDefinitionId: null }], count: 1, limit: 100, page: 1 })
        : undefined,
    );
    mountWithSlug();
    const picker = await screen.findByRole('combobox', { name: 'Fixture' });
    fireEvent.keyDown(picker, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: 'Chest pain visit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    await waitFor(() => expect(runBodies).toHaveLength(1));
    expect(runBodies[0]).toEqual({ fixtureId: 'fx-1' });
  });

  it('F-14: withholds Run while the workflow has unsaved changes and offers Save and run', async () => {
    const onSaveAndRun = vi.fn(async () => true);
    renderWithProviders(
      <GraphStoreProvider>
        <Capture>
          <TestTab definitionId="def-1" slug="scribe" unsavedChanges onSave={onSaveAndRun} />
        </Capture>
      </GraphStoreProvider>,
    );
    act(() => holder.api?.getState().hydrate(NODES, EDGES, { connections: ['api'], sources: [], contextSchema: { inline: DEFAULT_IO } }));
    expect(screen.getByRole('button', { name: 'Run test' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save and run' }));
    await waitFor(() => expect(onSaveAndRun).toHaveBeenCalled());
    await waitFor(() => expect(runBodies).toHaveLength(1));
  });

  it('F-15: Reset asks before stopping a live run', async () => {
    mountWithSlug();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(cancelled).toBe(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop and reset' }));
    await waitFor(() => expect(cancelled).toBe(1));
    await waitFor(() => expect(inspectorEmpty()).toBeTruthy());
  });

  it('F-16 / F-18: names the view freeze for what it does, says to use synthetic data, and hides PHI by default', async () => {
    renderWithProviders(
      <GraphStoreProvider>
        <Capture>
          <TestTab definitionId="def-1" slug="scribe" />
        </Capture>
      </GraphStoreProvider>,
    );
    act(() => holder.api?.getState().hydrate(NODES, EDGES, { connections: ['api'], sources: [], contextSchema: { inline: DEFAULT_IO } }));
    expect(screen.getByRole('button', { name: 'Freeze view' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.getByText(/synthetic test data only/i)).toBeTruthy();
    expect(holder.api?.getState().hidePhi).toBe(true);
  });

  it('links the run id to its Workflow runs page', async () => {
    mountWithSlug();
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    const link = within(statusBar()).getByRole('link', { name: /open run run-1/i });
    expect(link.getAttribute('href')).toBe('/workflow-runs/run-1');
  });
});

describe('TestTab — TASK-1094 (recent test runs stay current)', () => {
  /** Count the GETs of the recent-runs list the menu reads. */
  function countRecentRunReads(): { count: () => number } {
    const base = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input), 'http://test.local').pathname;
        if (path === '/api/hope/admin/workflow-runs' && (init?.method ?? 'GET') === 'GET') {
          reads += 1;
          return Response.json({ data: [], nextCursor: null, hasMore: false, limit: 10 });
        }
        return base(input, init);
      }),
    );
    return { count: () => reads };
  }

  function mountWithSlug() {
    renderWithProviders(
      <GraphStoreProvider>
        <Capture>
          <TestTab definitionId="def-1" slug="scribe" />
        </Capture>
      </GraphStoreProvider>,
    );
    act(() => holder.api?.getState().hydrate(NODES, EDGES, { connections: ['api'], sources: [], contextSchema: { inline: DEFAULT_IO } }));
  }

  it('re-reads the list when a run starts and again when it ends, so the menu never lags the run just made', async () => {
    const reads = countRecentRunReads();
    mountWithSlug();
    await waitFor(() => expect(reads.count()).toBe(1));

    await startRun();
    await waitFor(() => expect(reads.count()).toBe(2));

    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    emit('run.completed', { status: 'COMPLETED', durationMs: 5000, tokens: { in: 1, out: 1 } });
    await waitFor(() => expect(reads.count()).toBe(3));
  });

  it('R2-D: re-reads once more shortly after the end, because the read model records the terminal status a moment after the stream shows it', async () => {
    const reads = countRecentRunReads();
    mountWithSlug();
    await waitFor(() => expect(reads.count()).toBe(1));
    await startRun();
    emit('run.started', { kind: 'workflow', slug: 'scribe', versionNumber: 7 });
    emit('run.failed', { status: 'FAILED', durationMs: 5, error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' }, tokens: { in: 0, out: 0 } });
    await waitFor(() => expect(reads.count()).toBe(3));
    await waitFor(() => expect(reads.count()).toBe(4), { timeout: 4000 });
  });
});
