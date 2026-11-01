/**
 * TASK-1114 review fixes on the Workflow Studio debug dock, rendered alone over a fake run
 * controller (the editor-level behaviour lives in `workflow-studio-dock.task1114.test.tsx`).
 * The Run Inspector is a prop recorder: what the dock HANDS it is the contract under test.
 *
 *  - U-2 (AC-3): the inspector gets `{ connectionId: name }` for the working tenant, both tiers.
 *  - U-7: the dock's height is clamped to 70% of the editor it sits in, so it never covers the canvas.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunInspectorProps } from '@/shared/run-inspector';
import { createTestQueryClient } from '@/test/render';
import { GraphStoreProvider } from '../../../store/graph-store-provider';
import type { TestRunController } from '../../test-tab/use-test-run';
import { dockMaxHeight } from '../dock-preferences';
import { WorkflowDebugDock } from '../workflow-debug-dock';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
const inspector = vi.hoisted(() => ({ props: null as RunInspectorProps | null }));
vi.mock('@/shared/run-inspector', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/run-inspector')>()),
  RunInspector: (props: RunInspectorProps) => {
    inspector.props = props;
    return <section aria-label="Run inspector" />;
  },
}));

function controller(overrides: Partial<TestRunController> = {}): TestRunController {
  return {
    runId: null,
    streamStatus: 'idle',
    streamError: null,
    reconnect: vi.fn(),
    events: [],
    viewCount: null,
    startedLocalAt: null,
    starting: false,
    lastStartBody: null,
    cancelling: false,
    rerun: vi.fn(async () => null),
    cancel: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as TestRunController;
}

function mount(ui: ReactNode) {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <GraphStoreProvider>{ui}</GraphStoreProvider>
    </QueryClientProvider>,
  );
}

let paths: string[] = [];
beforeEach(() => {
  paths = [];
  inspector.props = null;
  window.localStorage.clear();
  window.localStorage.setItem('hope.workflow-studio.debug-dock.v1', JSON.stringify({ open: true, height: 320, layouts: {} }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      paths.push(path);
      if (path === '/api/hope/admin/providers/llm') return Response.json([{ id: 'conn-own', provider: 'openai', slug: 'openai-clinic', name: 'Clinic OpenAI' }]);
      if (path === '/api/hope/admin/providers/llm/platform-defaults') return Response.json({ connections: [{ id: 'conn-sys', provider: 'azure' }] });
      return Response.json({ message: 'nope' }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WorkflowDebugDock — connection names (review U-2)', () => {
  it('hands the inspector { id: name } for the tenant’s connections and the platform defaults', async () => {
    mount(<WorkflowDebugDock controller={controller()} onOpenTest={vi.fn()} />);
    await waitFor(() => expect(inspector.props?.connectionNames).toEqual({ 'conn-own': 'Clinic OpenAI', 'conn-sys': 'Platform · azure' }));
    expect(paths).toContain('/api/hope/admin/providers/llm');
  });
});

/** The editor the dock sits in reports `height` px through a ResizeObserver. */
function observeHeight(height: number) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = [{ inlineSize: 1200, blockSize: height }];
        const entry = { target, contentRect: { width: 1200, height } as DOMRectReadOnly, borderBoxSize: size, contentBoxSize: size };
        queueMicrotask(() => this.callback([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    },
  );
}

describe('WorkflowDebugDock — height is a share of the editor (review U-7)', () => {
  it('dockMaxHeight: 70% of the editor, within the absolute bounds; unknown = the absolute max', () => {
    expect(dockMaxHeight(400)).toBe(280);
    expect(dockMaxHeight(2000)).toBe(720);
    expect(dockMaxHeight(100)).toBe(160);
    expect(dockMaxHeight(null)).toBe(720);
  });

  it('a short editor clamps the rendered height, the separator range and End', async () => {
    observeHeight(400);
    mount(
      <div data-testid="editor">
        <WorkflowDebugDock controller={controller()} onOpenTest={vi.fn()} />
      </div>,
    );
    await act(async () => undefined);
    const separator = screen.getByRole('separator', { name: 'Resize the debug console' });
    expect(separator.getAttribute('aria-valuemax')).toBe('280');
    expect(separator.getAttribute('aria-valuenow')).toBe('280');
    const body = document.querySelector<HTMLElement>('[data-slot="debug-dock-body"]')!;
    expect(body.style.height).toBe('280px');
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(body.style.height).toBe('160px');
    fireEvent.keyDown(separator, { key: 'End' });
    expect(body.style.height).toBe('280px');
  });
});
