/**
 * TASK-1188 J4 — re-sync a tenant from the platform reference set and read the result: what each kind added,
 * the warnings, and the agents bound to a model the tenant may not use (`modelFlags`), in plain words.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ReferenceSetSyncDialog } from '../reference-set-sync-dialog';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const KINDS = {
  contextSchemas: { added: 0, skipped: 2, failed: 0 },
  promptTemplates: { added: 1, skipped: 16, failed: 0 },
  agents: { added: 2, skipped: 5, failed: 0 },
  agentAssignments: { added: 2, skipped: 5, failed: 0 },
  documentTemplates: { added: 0, skipped: 3, failed: 0 },
  workflowDefinitions: { added: 0, skipped: 4, failed: 1 },
};

function summary(patch: Record<string, unknown> = {}) {
  return {
    tenantId: 't-1',
    mode: 'missing-only',
    kinds: KINDS,
    warnings: ['workflowDefinitions/cardiology-intake: document template missing'],
    modelFlags: [
      { agentSlug: 'discharge-summary', modelSlug: 'qwen3-32b-awq', binding: 'primary', reason: 'NOT_PUBLISHED' },
      { agentSlug: 'referral-letter', modelSlug: 'gpt-4o', binding: 'fallback', reason: 'NOT_IN_PLAN' },
    ],
    ...patch,
  };
}

interface Recorded {
  url: string;
  method: string;
  body: unknown;
}

function stub(response: () => Response) {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return response();
    }),
  );
  return calls;
}

function renderDialog() {
  renderWithProviders(<ReferenceSetSyncDialog tenantId="t-1" tenantName="Sunrise Medical Group" open onOpenChange={() => {}} />);
  return screen.findByRole('dialog', { name: 'Sync platform content into Sunrise Medical Group' });
}

describe('ReferenceSetSyncDialog (TASK-1188 J4)', () => {
  it('runs a missing-only sync only after the confirm click', async () => {
    const calls = stub(() => Response.json(summary()));
    const dialog = await renderDialog();
    expect(calls).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ url: '/api/hope/admin/tenants/t-1/reference-set/sync', method: 'POST', body: { mode: 'missing-only' } });
  });

  it('lists the agents bound to a model the tenant may not use, with the reason in plain words', async () => {
    stub(() => Response.json(summary()));
    const dialog = await renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    const flags = await within(dialog).findByRole('table', { name: 'Agents bound to a model this tenant may not use' });
    const rows = within(flags).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('discharge-summary');
    expect(rows[0]!.textContent).toContain('qwen3-32b-awq');
    expect(rows[0]!.textContent).toContain('Selected model');
    expect(rows[0]!.textContent).toContain('Not published to this tenant');
    expect(rows[1]!.textContent).toContain('Fallback');
    expect(rows[1]!.textContent).toContain('Not in this tenant’s plan');
    expect(within(dialog).getByText(/tenant admins were notified/i)).toBeTruthy();
    // The per-kind outcome and the warnings stay readable beside the flags.
    expect(within(dialog).getByRole('table', { name: 'What the sync copied' }).textContent).toContain('Agents');
    expect(within(dialog).getByText(/cardiology-intake/)).toBeTruthy();
  });

  it('says so when every copied agent can use its models', async () => {
    stub(() => Response.json(summary({ modelFlags: [], warnings: [] })));
    const dialog = await renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    expect(await within(dialog).findByText('Every copied agent can use its models in this tenant.')).toBeTruthy();
    expect(within(dialog).queryByRole('table', { name: 'Agents bound to a model this tenant may not use' })).toBeNull();
  });

  it('treats an older gateway without modelFlags as "nothing flagged", not an error', async () => {
    const legacy: Record<string, unknown> = summary({ warnings: [] });
    delete legacy.modelFlags;
    stub(() => Response.json(legacy));
    const dialog = await renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    expect(await within(dialog).findByText('Every copied agent can use its models in this tenant.')).toBeTruthy();
  });

  it('shows the error in the dialog when the sync fails', async () => {
    stub(() => Response.json({ message: 'Writing another tenant is a platform-administrator action' }, { status: 403 }));
    const dialog = await renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('platform-administrator');
  });

  it('has no axe violations with a flagged result', async () => {
    stub(() => Response.json(summary()));
    const dialog = await renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    await within(dialog).findByRole('table', { name: 'Agents bound to a model this tenant may not use' });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});
