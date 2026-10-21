/**
 * TASK-1080 F-10 — a version row's Publish freezes the version and (by default) makes it the one the
 * slug serves. It used to fire on click; it now asks first, naming the consequence, with the
 * activation as an explicit choice.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { VersionHistorySheet } from '../version-history-sheet';
import { DISCHARGE_VERSIONS, LINEAGES, session } from './fixtures';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/workflow-studio/d-v2' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

function stub() {
  const writes: Array<{ path: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if ((init?.method ?? 'GET') !== 'GET') {
        writes.push({ path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
        return Response.json({ ...DISCHARGE_VERSIONS[0], id: 'd-v3', status: 'PUBLISHED' });
      }
      if (path === '/api/auth/session') return Response.json(session());
      if (path.endsWith('/lineages')) return Response.json({ count: 1, page: 1, limit: 5, data: [LINEAGES[0]] });
      if (path.endsWith('/d-v2/versions')) return Response.json(DISCHARGE_VERSIONS);
      return Response.json({});
    }),
  );
  return writes;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function choosePublishForV3() {
  const sheet = await screen.findByRole('dialog');
  await within(sheet).findByText('v3');
  fireEvent.pointerDown(within(sheet).getByRole('button', { name: 'Actions for v3' }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /publish/i }));
}

describe('LineageVersionsPanel — Publish asks first (F-10)', () => {
  it('names the consequence and publishes active only after the confirmation', async () => {
    const writes = stub();
    renderWithProviders(<VersionHistorySheet slug="discharge" currentDefinitionId="d-v2" open onOpenChange={() => undefined} />);
    await choosePublishForV3();
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/v3 becomes the active version/i)).toBeTruthy();
    expect(writes).toHaveLength(0);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Publish v3' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ path: '/api/hope/admin/workflow-definitions/d-v3/publish', body: { activate: true } });
  });

  it('can publish without activating', async () => {
    const writes = stub();
    renderWithProviders(<VersionHistorySheet slug="discharge" currentDefinitionId="d-v2" open onOpenChange={() => undefined} />);
    await choosePublishForV3();
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('switch', { name: /make v3 the active version/i }));
    expect(within(confirm).getByText(/keeps serving/i)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Publish v3' }));
    await waitFor(() => expect(writes[0]?.body).toEqual({ activate: false }));
  });
});
