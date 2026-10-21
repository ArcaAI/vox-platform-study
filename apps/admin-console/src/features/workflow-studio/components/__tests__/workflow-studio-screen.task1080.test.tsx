/**
 * TASK-1080 F-11 — a failed node-registry read opened the studio with an EMPTY palette and no
 * safety classes, as if the registry had no nodes. It is now an error state with a retry.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ExistingDefinitionBody } from '../workflow-studio-screen';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../workflow-studio-editor', () => ({
  WorkflowStudioEditor: ({ registryNodes }: { registryNodes: unknown[] }) => <div data-testid="editor">{registryNodes.length} node types</div>,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('ExistingDefinitionBody — registry failure (F-11)', () => {
  it('shows an error with Retry instead of an empty palette, and opens the editor once the registry loads', async () => {
    let registryFails = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const path = new URL(String(input), 'http://test.local').pathname;
        if (path === '/api/hope/admin/workflow-nodes') {
          return registryFails ? Response.json({ message: 'Service Unavailable' }, { status: 503 }) : Response.json({ nodes: [{ type: 'core.note', classes: [] }], registryChecksum: 'x' });
        }
        if (path === '/api/hope/admin/workflow-definitions/d-1') return Response.json({ id: 'd-1', version: 1 }, { headers: { etag: '"1"' } });
        return Response.json({});
      }),
    );
    renderWithProviders(<ExistingDefinitionBody definitionId="d-1" />);
    expect(await screen.findByText(/node registry could not be loaded/i)).toBeTruthy();
    expect(screen.queryByTestId('editor')).toBeNull();

    registryFails = false;
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(screen.getByTestId('editor').textContent).toBe('1 node types'));
  });
});
