/**
 * TASK-1080 F-25 — deleting a saved fixture is destructive and tenant-wide: it asks first.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { FixturePicker } from '../fixture-picker';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

let deletes = 0;
beforeEach(() => {
  deletes = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if ((init?.method ?? 'GET') === 'DELETE') {
        deletes += 1;
        return Response.json({ id: 'fx-1' });
      }
      if (path === '/api/hope/admin/workflow-test-fixtures') {
        return Response.json({ data: [{ id: 'fx-1', name: 'Chest pain visit', workflowDefinitionId: null }], count: 1, limit: 100, page: 1 });
      }
      return Response.json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('FixturePicker — delete asks first (F-25)', () => {
  it('deletes only after the confirmation', async () => {
    const onChange = vi.fn();
    renderWithProviders(<FixturePicker workflowDefinitionId="def-1" value="fx-1" onChange={onChange} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete selected fixture' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Chest pain visit/)).toBeTruthy();
    expect(deletes).toBe(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete fixture' }));
    await waitFor(() => expect(deletes).toBe(1));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  });
});
