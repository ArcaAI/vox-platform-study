/**
 * TASK-1094 lane E — Workflow Studio editor (TASK-1093 M7 + a minor).
 *
 *  - M7: Validate checked the SAVED definition while the canvas showed something else, so a graph the
 *    admin had just broken (or just fixed) validated against yesterday's version. Validate now
 *    refuses a dirty buffer and says why, exactly like Publish — and sends nothing while it does.
 *  - a fresh draft opens fitted to the view instead of leaving the viewport wherever the first
 *    paint left it.
 */
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { WorkflowStudioEditor } from '../workflow-studio-editor';
import type { WorkflowDefinition, WorkflowNodeDescriptor } from '../../api/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

interface CanvasStubProps {
  fitViewKey?: number;
  emptyState?: ReactNode;
  onNodesChange?: (next: { id: string; position: { x: number; y: number } }[]) => void;
}
let capturedCanvasProps: CanvasStubProps | null = null;
vi.mock('@arcaai/ui/components/workflow-canvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arcaai/ui/components/workflow-canvas')>();
  return {
    ...actual,
    WorkflowCanvas: (props: CanvasStubProps) => {
      capturedCanvasProps = props;
      return <div data-testid="canvas-stub" />;
    },
  };
});
vi.mock('../palette', () => ({ PaletteRail: () => <div data-testid="palette-stub" /> }));
vi.mock('../inspector', () => ({ InspectorPanel: () => <div data-testid="inspector-stub" /> }));
vi.mock('../../lib/ensure-canvas-layout', () => ({
  layoutClusteredGraph: async () => null,
}));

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
    graph: { version: 1, nodes: [{ id: 'n1', type: 'core.note', config: {}, position: { x: 10, y: 10 } }], edges: [] },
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
    ...overrides,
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

function installFetch(): { posts: string[] } {
  const posts: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if ((init?.method ?? 'GET') === 'POST') posts.push(path);
      if (path.endsWith('/prompt-bindings')) return Response.json([]);
      return Response.json(definition({ status: 'VALIDATED', version: 2 }), { headers: { etag: '"2"' } });
    }),
  );
  return { posts };
}

const moveNode = () =>
  act(() => {
    capturedCanvasProps?.onNodesChange?.([{ id: 'n1', position: { x: 400, y: 250 } }]);
  });

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  capturedCanvasProps = null;
});

describe('WorkflowStudioEditor — TASK-1094', () => {
  it('M7: withholds Validate while the canvas has unsaved changes, says why, and sends nothing', () => {
    const { posts } = installFetch();
    renderWithProviders(<WorkflowStudioEditor definition={definition()} etag='"1"' registryNodes={[NOTE]} />);
    const validate = () => screen.getByRole('button', { name: 'Validate' }) as HTMLButtonElement;
    expect(validate().disabled).toBe(false);

    moveNode();

    expect(validate().disabled).toBe(true);
    expect(screen.getByText(/save your changes first/i)).toBeTruthy();
    fireEvent.click(validate());
    expect(posts.filter((path) => path.endsWith('/validate'))).toHaveLength(0);
  });

  it('M7: a clean buffer still validates the saved definition', async () => {
    const { posts } = installFetch();
    renderWithProviders(<WorkflowStudioEditor definition={definition()} etag='"1"' registryNodes={[NOTE]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Validate' }));

    await waitFor(() => expect(posts.filter((path) => path.endsWith('/validate'))).toHaveLength(1));
  });

  it('fits the view once a saved graph is on the canvas, so a fresh draft opens centred', async () => {
    installFetch();
    renderWithProviders(<WorkflowStudioEditor definition={definition()} etag='"1"' registryNodes={[NOTE]} />);

    await waitFor(() => expect(capturedCanvasProps?.fitViewKey ?? 0).toBeGreaterThan(0));
  });
});
