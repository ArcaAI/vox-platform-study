/**
 * TASK-1188 C-3 / J5 — publish a built-in model to chosen tenants from the availability dialog: a tenant
 * multi-select (none = every tenant), a dry-run impact (tenants, agents AND workflows) before anything is
 * written, the write's If-Match pinned to the version read when the dialog opened, and a 412 explained in
 * the dialog rather than lost in a toast.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { BASE_MODEL } from './fixtures.task1019';
import { stubRoutes, type Call } from './fixtures.task1166';
import { AvailabilityDialog } from '../availability-dialog';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const MODEL = { ...BASE_MODEL, id: 'm-1', name: 'qwen3-32b-awq', slug: 'qwen3-32b-awq', servedBy: 'vllm' };
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANTS = [
  { id: 't-1', name: 'Meadowbrook Clinics', key: 'meadowbrook' },
  { id: 't-2', name: 'Sahya Heart Institute', key: 'sahya' },
  { id: SYSTEM, name: 'System', key: 'system' },
];

const NO_IMPACT = { tenantCount: 0, agentCount: 0, workflowCount: 0, tenants: [], agents: [], workflows: [] };
const LOSES_T2 = {
  tenantCount: 1,
  agentCount: 2,
  workflowCount: 1,
  tenants: [{ id: 't-2', name: 'Sahya Heart Institute', plan: 'PRO' }],
  agents: [
    { tenantId: 't-2', id: 'a-1', name: 'Discharge summary' },
    { tenantId: 't-2', id: 'a-2', name: 'Referral letter' },
  ],
  workflows: [{ tenantId: 't-2', id: 'w-1', name: 'Cardiology intake' }],
};

interface Body {
  limitedToPlans?: string[];
  limitedToTenants?: string[];
  dryRun: boolean;
  expectedVersion?: number;
}

/** Today: every plan, published to `current` tenants. A dry run that drops t-2 reports LOSES_T2. */
function routes({ current = [] as string[], conflict = false } = {}) {
  return stubRoutes((call: Call) => {
    if (call.url.includes('/admin/tenants')) return Response.json({ data: TENANTS, total: TENANTS.length });
    if (call.url.endsWith('admin/ai-models/m-1') && call.method === 'GET') {
      return new Response(JSON.stringify(MODEL), { headers: { 'content-type': 'application/json', etag: '"4"' } });
    }
    if (call.url.endsWith('admin/ai-models/m-1/availability') && call.method === 'PATCH') {
      const body = call.body as Body;
      if (!body.dryRun && conflict) return Response.json({ message: 'stale' }, { status: 412 });
      const next = body.limitedToTenants ?? current;
      const losesT2 = next.length > 0 && !next.includes('t-2') && (current.length === 0 || current.includes('t-2'));
      return Response.json({
        modelId: 'm-1',
        slug: 'qwen3-32b-awq',
        limitedToPlans: body.limitedToPlans ?? [],
        previousLimitedToPlans: [],
        losingPlans: [],
        limitedToTenants: next,
        previousLimitedToTenants: current,
        applied: !body.dryRun,
        version: 4,
        impact: losesT2 ? LOSES_T2 : NO_IMPACT,
      });
    }
    return undefined;
  });
}

const patches = (calls: Call[]) => calls.filter((call) => call.method === 'PATCH').map((call) => ({ body: call.body as Body, headers: call.headers as unknown as Headers }));

async function openDialog() {
  renderWithProviders(<AvailabilityDialog model={MODEL} open onOpenChange={() => {}} />);
  return screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
}

async function chooseOnlyMeadowbrook(dialog: HTMLElement) {
  const publish = await within(dialog).findByRole('group', { name: 'Published to' });
  fireEvent.click(within(publish).getByRole('radio', { name: 'Only chosen tenants' }));
  fireEvent.click(await within(publish).findByRole('checkbox', { name: 'Meadowbrook Clinics' }));
}

describe('AvailabilityDialog — publish to tenants (TASK-1188 C-3)', () => {
  it('opens on the tenants the model is published to today, and never offers the SYSTEM tenant', async () => {
    routes({ current: ['t-1'] });
    const dialog = await openDialog();
    const publish = await within(dialog).findByRole('group', { name: 'Published to' });
    await waitFor(() => expect(within(publish).getByRole('radio', { name: 'Only chosen tenants' }).getAttribute('aria-checked')).toBe('true'));
    expect((await within(publish).findByRole('checkbox', { name: 'Meadowbrook Clinics' })).getAttribute('aria-checked')).toBe('true');
    expect(within(publish).getByRole('checkbox', { name: 'Sahya Heart Institute' }).getAttribute('aria-checked')).toBe('false');
    expect(within(publish).queryByRole('checkbox', { name: 'System' })).toBeNull();
  });

  it('shows the tenants, agents and workflows that lose the model before anything is written', async () => {
    const calls = routes();
    const dialog = await openDialog();
    await chooseOnlyMeadowbrook(dialog);
    const impact = await within(dialog).findByRole('region', { name: 'Impact' });
    await waitFor(() => expect(impact.textContent).toContain('1 tenant'));
    expect(impact.textContent).toContain('2 agents');
    expect(impact.textContent).toContain('1 workflow');
    expect(within(impact).getByRole('table', { name: 'Tenants that lose access' }).textContent).toContain('Sahya Heart Institute');
    expect(within(impact).getByRole('list', { name: 'Workflows bound to this model' }).textContent).toContain('Cardiology intake');
    const sent = patches(calls);
    expect(sent.every((patch) => patch.body.dryRun)).toBe(true);
    expect(sent.some((patch) => JSON.stringify(patch.body.limitedToTenants) === JSON.stringify(['t-1']))).toBe(true);
  });

  it('publishes with If-Match set to the version read when the dialog opened', async () => {
    const calls = routes();
    const dialog = await openDialog();
    await chooseOnlyMeadowbrook(dialog);
    const apply = await within(dialog).findByRole('button', { name: 'Limit anyway' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(patches(calls).some((patch) => !patch.body.dryRun)).toBe(true));
    const write = patches(calls).find((patch) => !patch.body.dryRun)!;
    expect(write.body).toMatchObject({ limitedToTenants: ['t-1'], limitedToPlans: [], dryRun: false, expectedVersion: 4 });
    expect(write.headers.get('if-match')).toBe('"4"');
  });

  it('explains a 412 in the dialog and offers to reload, instead of closing', async () => {
    routes({ conflict: true });
    const onOpenChange = vi.fn();
    renderWithProviders(<AvailabilityDialog model={MODEL} open onOpenChange={onOpenChange} />);
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await chooseOnlyMeadowbrook(dialog);
    const apply = await within(dialog).findByRole('button', { name: 'Limit anyway' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    expect(await within(dialog).findByText('This was changed by someone else after you opened it')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Reload latest' })).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('blocks the save while "Only chosen tenants" has no tenant ticked, and says why', async () => {
    routes();
    const dialog = await openDialog();
    const publish = await within(dialog).findByRole('group', { name: 'Published to' });
    fireEvent.click(within(publish).getByRole('radio', { name: 'Only chosen tenants' }));
    expect(within(dialog).getAllByText('Choose at least one tenant, or publish to every tenant.').length).toBeGreaterThan(0);
    expect((within(dialog).getByRole('button', { name: 'Publish to chosen tenants' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('has no axe violations while showing a publish impact', async () => {
    routes();
    const dialog = await openDialog();
    await chooseOnlyMeadowbrook(dialog);
    const impact = await within(dialog).findByRole('region', { name: 'Impact' });
    await waitFor(() => expect(impact.textContent).toContain('1 workflow'));
    expect(await axe(dialog)).toHaveNoViolations();
  });
});
