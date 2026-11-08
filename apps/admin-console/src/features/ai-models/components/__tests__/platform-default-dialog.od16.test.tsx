/**
 * TASK-1166 OD-16 — the platform-default dialog. Only the three kinds an election can WRITE
 * (speech to text, text generation, text to speech) are editable checkboxes. Every other kind the
 * model is the platform default for comes from a SYSTEM routing-policy default; it is shown read-only
 * with a hint saying where it is set, and it is never sent in the PATCH.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { PlatformDefaultDialog } from '../platform-default-dialog';
import { BASE_MODEL, stubFetch } from './fixtures.task1019';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const MODEL = { ...BASE_MODEL, resourceStatus: 'ENABLED' as const, isPlatformDefaultFor: ['SPEECH_TO_TEXT', 'NAMED_ENTITY_RECOGNITION', 'PII_DETECTION'] as typeof BASE_MODEL.isPlatformDefaultFor };

function open() {
  const calls = stubFetch((url) => {
    if (url.endsWith('/platform-default')) return Response.json({ ...MODEL, isPlatformDefaultFor: ['SPEECH_TO_TEXT', 'TEXT_GENERATION', 'NAMED_ENTITY_RECOGNITION', 'PII_DETECTION'] });
    return Response.json([MODEL]);
  });
  renderWithProviders(<PlatformDefaultDialog model={MODEL} open onOpenChange={() => undefined} />);
  return { calls, dialog: screen.getByRole('dialog', { name: 'Platform default for tasks' }) };
}

describe('PlatformDefaultDialog — writable vs routing-policy kinds (OD-16)', () => {
  it('offers checkboxes for the three writable kinds only', () => {
    const { dialog } = open();
    const tasks = within(dialog).getByRole('list', { name: 'Tasks' });
    expect(within(tasks).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label') ?? box.id)).toHaveLength(3);
    for (const label of ['Speech to text', 'Text generation', 'Text to speech']) expect(within(dialog).getByRole('checkbox', { name: label })).toBeDefined();
    for (const label of ['Named-entity recognition', 'PII detection', 'Content safety', 'Embedding']) {
      expect(within(dialog).queryByRole('checkbox', { name: label })).toBeNull();
    }
  });

  it('shows the other kinds the model holds read-only, saying they are set on the routing policy', () => {
    const { dialog } = open();
    const held = within(dialog).getByRole('list', { name: 'Set on the routing policy' });
    expect(within(held).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Named-entity recognition', 'PII detection']);
    expect(within(dialog).getByText(/routing policy/i, { selector: 'p' })).toBeDefined();
  });

  it('PATCHes only the writable kinds; the routing-policy kinds are never sent', async () => {
    const { dialog, calls } = open();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Text generation' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /every tenant/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save defaults' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')!.body).toEqual({ tasks: ['SPEECH_TO_TEXT', 'TEXT_GENERATION'] });
  });
});
