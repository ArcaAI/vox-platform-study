/**
 * TASK-1157 AC-20 — when the `admin/document-templates` catalog request fails, the Document
 * template field says so and offers Retry, which refetches. fetch is stubbed at the network boundary.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { AgentSimpleParameters } from '../simple-parameters';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentSimpleParameters — document template catalog failure (TASK-1157 AC-20)', () => {
  it('shows "Couldn’t load the document templates" with Retry, and Retry refetches the catalog', async () => {
    let templateRequests = 0;
    let failing = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('auth/session')) return Response.json({ user: { id: 'u', roles: [] }, effectiveIsElevated: false, isElevated: false });
        if (url.includes('ai-models/catalogue')) return Response.json({ providers: [], models: [] });
        if (url.includes('document-templates')) {
          templateRequests += 1;
          if (failing) return Response.json({ statusCode: 500, message: 'boom' }, { status: 500 });
          return Response.json([{ id: 'dt', name: 'SOAP layout', slug: 'soap', status: 'APPROVED', pinnedVersionNumber: 2, isDefault: true }]);
        }
        return Response.json([]);
      }),
    );
    renderWithProviders(
      <AgentSimpleParameters task="TEXT_GENERATION" modelId="" value={{}} onChange={() => undefined} documentTemplateSlug={null} onDocumentTemplateChange={() => undefined} />,
    );

    expect(await screen.findByText('Couldn’t load the document templates')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    const before = templateRequests;
    expect(before).toBeGreaterThan(0);

    failing = false;
    fireEvent.click(retry);
    await waitFor(() => expect(templateRequests).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText('Couldn’t load the document templates')).toBeNull());
    expect(screen.getByLabelText('Document template')).toBeTruthy();
  });
});
