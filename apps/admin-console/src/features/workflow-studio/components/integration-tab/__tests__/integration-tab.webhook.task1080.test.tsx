/**
 * TASK-1080 F-09 — the Integration tab can issue / rotate the inbound webhook secret and shows the
 * hook URL. Rotating breaks the previous secret immediately, so it asks first; the secret is shown
 * once, with copy.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { IntegrationTab } from '../integration-tab';

const { definitionState } = vi.hoisted(() => ({ definitionState: { current: {} as Record<string, unknown> } }));
vi.mock('../../../api/hooks', () => ({ useWorkflowDefinition: () => definitionState.current }));
vi.mock('@/shared/catalog', () => ({ useContextSchemaDefinition: () => ({ definition: null, versionNumber: null, isLoading: false }) }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

function useDefinition(connections: string[], status = 'PUBLISHED') {
  definitionState.current = {
    isPending: false,
    isError: false,
    error: null,
    data: {
      etag: '"1"',
      data: {
        id: 'def-1',
        slug: 'discharge-summary',
        name: 'Discharge Summary',
        versionNumber: 3,
        status,
        isActive: true,
        graph: { version: 1, nodes: [{ id: 'n_trigger', type: 'core.trigger', config: {} }], edges: [], settings: { connections, sources: [] } },
      },
    },
  };
}

let posts: string[] = [];
beforeEach(() => {
  posts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if (init?.method === 'POST') {
        posts.push(path);
        return Response.json({ slug: 'discharge-summary', secret: 'whsec_once', rotatedAt: '2026-10-21T10:00:00.000Z', hookUrl: '/api/v1/hooks/workflows/hook-9' });
      }
      return Response.json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('IntegrationTab — webhook (F-09)', () => {
  it('rotates the secret only after confirming, then shows it once with the hook URL', async () => {
    useDefinition(['api', 'webhook']);
    renderWithProviders(<IntegrationTab definitionId="def-1" />);
    const section = screen.getByRole('region', { name: 'Webhook' });
    fireEvent.click(within(section).getByRole('button', { name: /issue or rotate secret/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/stops working immediately/i)).toBeTruthy();
    expect(posts).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate secret' }));
    await waitFor(() => expect(posts).toEqual(['/api/hope/admin/workflow-definitions/slug/discharge-summary/webhook-secret']));
    expect(await within(section).findByText('whsec_once')).toBeTruthy();
    expect(within(section).getByText(/hooks\/workflows\/hook-9/)).toBeTruthy();
    expect(within(section).getByText(/not shown again/i)).toBeTruthy();
    expect(within(section).getByRole('button', { name: /copy the webhook secret/i })).toBeTruthy();
    expect(toast.success).toHaveBeenCalled();
  });

  it('says the webhook is off when the workflow does not enable it', () => {
    useDefinition(['api']);
    renderWithProviders(<IntegrationTab definitionId="def-1" />);
    const section = screen.getByRole('region', { name: 'Webhook' });
    expect(within(section).getByText(/turned off/i)).toBeTruthy();
    expect(within(section).queryByRole('button', { name: /issue or rotate secret/i })).toBeNull();
  });

  it('explains a refusal for a lineage with no published version in plain words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: "Workflow 'discharge-summary' not found." }, { status: 404 })));
    useDefinition(['api', 'webhook'], 'DRAFT');
    renderWithProviders(<IntegrationTab definitionId="def-1" />);
    const section = screen.getByRole('region', { name: 'Webhook' });
    fireEvent.click(within(section).getByRole('button', { name: /issue or rotate secret/i }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Rotate secret' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/publish a version first/i)));
  });
});
