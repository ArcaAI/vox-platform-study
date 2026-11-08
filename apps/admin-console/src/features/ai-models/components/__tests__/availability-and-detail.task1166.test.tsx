/**
 * TASK-1166 W5-C2 (AC-C5, AC-C6) — the availability editor (All tenants vs chosen plans, dry-run impact before the save) and the model
 * detail drawer (capabilities, served by, availability, task defaults, residency link, 7-day usage).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { BASE_MODEL, modelWith } from './fixtures.task1019';
import { stubRoutes, type Call } from './fixtures.task1166';
import { AvailabilityDialog } from '../availability-dialog';
import { ModelDetailDrawer } from '../model-detail-drawer';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const MODEL = { ...BASE_MODEL, id: 'm-1', name: 'qwen3-32b-awq', slug: 'qwen3-32b-awq', servedBy: 'vllm' };

function change(limitedToPlans: string[], previous: string[]) {
  return {
    modelId: 'm-1',
    slug: 'qwen3-32b-awq',
    limitedToPlans,
    previousLimitedToPlans: previous,
    losingPlans: [] as string[],
    applied: false,
    version: 4,
    impact: {
      tenantCount: 2,
      agentCount: 3,
      tenants: [
        { id: 't-1', name: 'Meadowbrook Clinics', plan: 'STARTER' },
        { id: 't-2', name: 'Sahya Heart Institute', plan: 'STARTER' },
      ],
      agents: [],
    },
  };
}

/** The API answers the dry run with the impact of the plans asked for, and the read of today's setting with `[]`. */
function availabilityRoutes(current: string[] = ['PRO', 'ENTERPRISE']) {
  return stubRoutes((call: Call) => {
    if (call.url.endsWith('admin/ai-models/m-1') && call.method === 'GET') return new Response(JSON.stringify(MODEL), { headers: { 'content-type': 'application/json', etag: '"4"' } });
    if (call.url.endsWith('admin/ai-models/m-1/availability') && call.method === 'PATCH') {
      const body = call.body as { limitedToPlans: string[]; dryRun: boolean };
      if (body.limitedToPlans.length === 0) {
        return Response.json({ ...change([], current), losingPlans: [], impact: { tenantCount: 0, agentCount: 0, tenants: [], agents: [] }, applied: !body.dryRun });
      }
      const losing = ['STARTER', 'PRO', 'ENTERPRISE'].filter((plan) => (current.length === 0 || current.includes(plan)) && !body.limitedToPlans.includes(plan));
      const gone = losing.length === 0;
      return Response.json({
        ...change(body.limitedToPlans, current),
        losingPlans: losing,
        applied: !body.dryRun,
        impact: gone ? { tenantCount: 0, agentCount: 0, tenants: [], agents: [] } : change([], []).impact,
      });
    }
    return undefined;
  });
}

function renderDialog() {
  return renderWithProviders(<AvailabilityDialog model={MODEL} open onOpenChange={() => {}} />);
}

describe('AvailabilityDialog', () => {
  it('opens on today\'s setting, read from the API', async () => {
    availabilityRoutes(['PRO', 'ENTERPRISE']);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'Only tenants on chosen plans' }).getAttribute('aria-checked')).toBe('true'));
    expect(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }).getAttribute('aria-checked')).toBe('true');
    expect(within(dialog).getByRole('checkbox', { name: 'Starter' }).getAttribute('aria-checked')).toBe('false');
    expect(within(dialog).getByText(/today: Clinical Pro, Enterprise/)).toBeTruthy();
  });

  it('states who loses the model, in numbers, before anything is saved', async () => {
    const calls = availabilityRoutes(['PRO', 'ENTERPRISE']);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }));
    const impact = await within(dialog).findByRole('region', { name: 'Impact' });
    await waitFor(() => expect(impact.textContent).toContain('2 tenants'));
    expect(impact.textContent).toContain('3 agents');
    expect(within(impact).getByRole('table', { name: 'Tenants that lose access' }).textContent).toContain('Meadowbrook Clinics');
    // Dry runs only so far: nothing has been written.
    expect(calls.filter((call) => call.method === 'PATCH').every((call) => (call.body as { dryRun: boolean }).dryRun)).toBe(true);
    expect(within(dialog).getByRole('button', { name: 'Limit anyway' })).toBeTruthy();
  });

  it('applies the change with If-Match and dryRun false', async () => {
    const calls = availabilityRoutes(['PRO', 'ENTERPRISE']);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }));
    const apply = await within(dialog).findByRole('button', { name: 'Limit anyway' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH' && (call.body as { dryRun: boolean }).dryRun === false)).toBe(true));
    const write = calls.find((call) => call.method === 'PATCH' && (call.body as { dryRun: boolean }).dryRun === false);
    expect(write?.body).toMatchObject({ limitedToPlans: ['ENTERPRISE'], dryRun: false, expectedVersion: 4 });
  });

  it('makes the model available to all tenants without an impact warning', async () => {
    availabilityRoutes(['ENTERPRISE']);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'Only tenants on chosen plans' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(dialog).getByRole('radio', { name: 'All tenants' }));
    expect(await within(dialog).findByRole('button', { name: 'Make available to all tenants' })).toBeTruthy();
    expect(await within(dialog).findByText('No tenant loses access.')).toBeTruthy();
  });

  it('blocks Save while no plan is chosen, with the reason beside the button', async () => {
    availabilityRoutes(['ENTERPRISE']);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Enterprise' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Enterprise' }));
    expect(within(dialog).getAllByText('Choose at least one plan, or choose All tenants.').length).toBeGreaterThan(0);
    expect((within(dialog).getByRole('button', { name: /^Limit to|Limit anyway/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a skeleton while the current setting is read, and an error if it cannot be', async () => {
    stubRoutes(({ url }) => (url.endsWith('admin/ai-models/m-1') ? Response.json({ message: 'nope' }, { status: 500 }) : undefined));
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    expect(within(dialog).getByRole('status', { name: 'Reading the current availability' })).toBeTruthy();
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Could not read');
  });

  it('has no axe violations while showing an impact', async () => {
    availabilityRoutes(['PRO', 'ENTERPRISE']);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Availability of qwen3-32b-awq' });
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Clinical Pro' }));
    await within(dialog).findByRole('table', { name: 'Tenants that lose access' });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

const DETAIL = modelWith('m-1', 'medgemma-7b-q4', 'SERVING', { slug: 'medgemma-7b-q4', servedBy: 'llama-cpp', provider: 'llama-cpp', isPlatformDefaultFor: ['TEXT_GENERATION'], limitedToPlans: [] });

function detailRoutes(usage: Response | undefined = undefined) {
  return stubRoutes(({ url }) => {
    if (url.endsWith('admin/ai-models/m-1')) return new Response(JSON.stringify(DETAIL), { headers: { 'content-type': 'application/json', etag: '"4"' } });
    if (url.includes('admin/inference-activity/summary'))
      return (
        usage ??
        Response.json({ requests: 18420, attempts: 18420, failedRequests: 147, failurePct: 0.8, fallbackServedPct: 1.1, p95LatencyMs: 3400, buckets: [{ attempts: 9000, fallbackServed: 100 }, { attempts: 9420, fallbackServed: 110 }] })
      );
    return undefined;
  });
}

const actions = { onEdit: vi.fn(), onChangeAvailability: vi.fn(), onUnregister: vi.fn() };

describe('ModelDetailDrawer', () => {
  it('shows capability, served by, availability, task defaults and the residency link', async () => {
    detailRoutes();
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /medgemma-7b-q4/ });
    expect(await within(drawer).findByText('All tenants')).toBeTruthy();
    expect(within(drawer).getByText('Self-hosted · billed to each tenant per use')).toBeTruthy();
    const defaults = within(drawer).getByRole('table', { name: 'Task defaults that use this model' });
    expect(within(defaults).getByRole('link', { name: 'Text generation' }).getAttribute('href')).toBe('/task-defaults');
    expect(within(drawer).getByRole('link', { name: 'Open in Model residency' }).getAttribute('href')).toBe('/model-residency');
  });

  it('shows the last 7 days of usage in numbers', async () => {
    const calls = detailRoutes();
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /medgemma-7b-q4/ });
    expect(await within(drawer).findByText('18,420')).toBeTruthy();
    expect(within(drawer).getByText('0.8%')).toBeTruthy();
    expect(within(drawer).getByText('3.4 s')).toBeTruthy();
    expect(within(drawer).getByText('210')).toBeTruthy();
    const summary = calls.find((call) => call.url.includes('inference-activity/summary'));
    expect(summary?.url).toContain('model=medgemma-7b-q4');
  });

  it('says usage is unavailable rather than showing zeros when the read fails', async () => {
    detailRoutes(Response.json({ message: 'nope' }, { status: 500 }));
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /medgemma-7b-q4/ });
    expect(await within(drawer).findByText('Usage is not available right now.')).toBeTruthy();
  });

  it('opens the availability editor, the edit sheet and the unregister confirm from the drawer', async () => {
    detailRoutes();
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /medgemma-7b-q4/ });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Change' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Unregister' }));
    expect(actions.onChangeAvailability).toHaveBeenCalledOnce();
    expect(actions.onEdit).toHaveBeenCalledOnce();
    expect(actions.onUnregister).toHaveBeenCalledOnce();
  });

  it('is honest about what the API does not report yet: tenants that switched it off', async () => {
    detailRoutes();
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /medgemma-7b-q4/ });
    expect(await within(drawer).findByText(/does not report these yet/)).toBeTruthy();
  });

  it('shows a skeleton while loading, and an error state with retry when the model cannot be read', async () => {
    stubRoutes(({ url }) => (url.endsWith('admin/ai-models/m-1') ? Response.json({ message: 'gone' }, { status: 404 }) : undefined));
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('status', { name: 'Loading model' })).toBeTruthy();
    expect(await within(drawer).findByRole('button', { name: /retry|try again/i })).toBeTruthy();
  });

  it('has no axe violations', async () => {
    detailRoutes();
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /medgemma-7b-q4/ });
    await within(drawer).findByText('18,420');
    expect(await axe(drawer)).toHaveNoViolations();
  });
});
