/**
 * TASK-1188 C-3 / J5 — publish a platform (SYSTEM) connection, and so every built-in model served on it, to
 * chosen tenants: from the built-in provider's Settings tab, with the dry-run impact (tenants × agents and
 * workflows) before the write, If-Match pinned to the version read when the dialog opened, and a 412 explained.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, KAYAL, NILAVU, SYSTEM_TENANT, providerRow, stubProviderFetch, type RecordedCall } from '../../__tests__/provider-fixtures.task1166';
import { BuiltInProviderDetail } from '../built-in-provider-detail';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toast.success.mockReset();
  toast.error.mockReset();
});

const rows = { [SYSTEM_TENANT]: BUILT_IN_ROWS };
const CONNECTION = `${SYSTEM_TENANT}:tts:speech-pool`;
const NO_IMPACT = { tenantCount: 0, agentCount: 0, workflowCount: 0, tenants: [], agents: [], workflows: [] };
const LOSES_KAYAL = {
  tenantCount: 1,
  agentCount: 1,
  workflowCount: 2,
  tenants: [{ id: KAYAL, name: 'Kayal Health Network', plan: 'ENTERPRISE' }],
  agents: [{ tenantId: KAYAL, id: 'a-1', name: 'Voice reply' }],
  workflows: [
    { tenantId: KAYAL, id: 'w-1', name: 'Discharge call' },
    { tenantId: KAYAL, id: 'w-2', name: 'Follow-up call' },
  ],
};

interface Body {
  limitedToTenants: string[];
  dryRun: boolean;
  expectedVersion: number;
}

function stub({ current = [] as string[], conflict = false, rows: systemRows = rows } = {}) {
  const headers: Headers[] = [];
  const calls = stubProviderFetch({
    rows: systemRows,
    override: (call: RecordedCall) => {
      if (!/^\/api\/hope\/admin\/ai-models\/connections\/[^/]+\/availability$/.test(call.path) || call.method !== 'PATCH') return undefined;
      const body = call.body as Body;
      if (!body.dryRun && conflict) return Response.json({ message: 'stale' }, { status: 412 });
      const losesKayal = body.limitedToTenants.length > 0 && !body.limitedToTenants.includes(KAYAL);
      return Response.json({
        connectionId: CONNECTION,
        service: 'tts',
        provider: 'openai-compatible',
        slug: 'speech-pool',
        limitedToTenants: body.limitedToTenants,
        previousLimitedToTenants: current,
        models: [{ id: 'tts-1', slug: 'kokoro-82m' }],
        applied: !body.dryRun,
        version: 7,
        impact: losesKayal ? LOSES_KAYAL : NO_IMPACT,
      });
    },
  });
  const original = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'PATCH') headers.push(new Headers(init.headers));
      return original(input, init);
    }),
  );
  return { calls, headers };
}

const patches = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'PATCH').map((call) => call.body as Body);

async function openDialog() {
  renderWithProviders(<BuiltInProviderDetail id="speech-pool" initialTab="settings" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Change who Text-to-speech is published to' }));
  return screen.findByRole('dialog', { name: 'Publish Speech pool to tenants' });
}

async function chooseOnlyNilavu(dialog: HTMLElement) {
  const publish = await within(dialog).findByRole('group', { name: 'Published to' });
  await waitFor(() => expect(within(publish).getByRole('radio', { name: 'Only chosen tenants' })).toBeTruthy());
  fireEvent.click(within(publish).getByRole('radio', { name: 'Only chosen tenants' }));
  fireEvent.click(await within(publish).findByRole('checkbox', { name: 'Nilavu Care Hospital' }));
}

describe('Publish a platform connection to tenants (TASK-1188 C-3)', () => {
  it('opens on the tenants it is published to today, and names the models the change applies to', async () => {
    stub({ current: [NILAVU] });
    const dialog = await openDialog();
    const publish = await within(dialog).findByRole('group', { name: 'Published to' });
    await waitFor(() => expect(within(publish).getByRole('radio', { name: 'Only chosen tenants' }).getAttribute('aria-checked')).toBe('true'));
    expect((await within(publish).findByRole('checkbox', { name: 'Nilavu Care Hospital' })).getAttribute('aria-checked')).toBe('true');
    expect(within(dialog).getByText(/kokoro-82m/)).toBeTruthy();
  });

  it('dry-runs the narrowing and shows tenants, agents and workflows before anything is written', async () => {
    const { calls } = stub();
    const dialog = await openDialog();
    await chooseOnlyNilavu(dialog);
    const impact = await within(dialog).findByRole('region', { name: 'Impact' });
    await waitFor(() => expect(impact.textContent).toContain('1 tenant'));
    expect(impact.textContent).toContain('1 agent');
    expect(impact.textContent).toContain('2 workflows');
    expect(within(impact).getByRole('table', { name: 'Tenants that lose access' }).textContent).toContain('Kayal Health Network');
    expect(within(impact).getByRole('list', { name: 'Workflows bound to these models' }).textContent).toContain('Follow-up call');
    expect(patches(calls).every((body) => body.dryRun)).toBe(true);
  });

  it('writes with If-Match set to the version the dialog read', async () => {
    const { calls, headers } = stub();
    const dialog = await openDialog();
    await chooseOnlyNilavu(dialog);
    const apply = await within(dialog).findByRole('button', { name: 'Limit anyway' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(patches(calls).some((body) => !body.dryRun)).toBe(true));
    const index = patches(calls).findIndex((body) => !body.dryRun);
    expect(patches(calls)[index]).toMatchObject({ limitedToTenants: [NILAVU], dryRun: false, expectedVersion: 7 });
    expect(headers[index]?.get('if-match')).toBe('"7"');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('explains a 412 in the dialog and offers to reload', async () => {
    stub({ conflict: true });
    const dialog = await openDialog();
    await chooseOnlyNilavu(dialog);
    const apply = await within(dialog).findByRole('button', { name: 'Limit anyway' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    expect(await within(dialog).findByText('This was changed by someone else after you opened it')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Reload latest' })).toBeTruthy();
  });

  it('has no axe violations while showing the impact', async () => {
    stub();
    const dialog = await openDialog();
    await chooseOnlyNilavu(dialog);
    const impact = await within(dialog).findByRole('region', { name: 'Impact' });
    await waitFor(() => expect(impact.textContent).toContain('2 workflows'));
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

/**
 * Since f82869fc2 a platform admin's SYSTEM-tier connection read carries `limitedToTenants`: the header and the card
 * say who the provider is published to, and the dialog seeds from the row (no read-only dry run), with the row's
 * version as the If-Match.
 */
describe('Published-to scope from the connection read (TASK-1188 C-3)', () => {
  const published = (lists: { llm?: string[]; stt?: string[] }) => ({
    [SYSTEM_TENANT]: [
      providerRow({ service: 'llm', provider: 'vllm', slug: 'vllm', name: 'HOPE vLLM', limitedToTenants: lists.llm, version: 5 }),
      providerRow({ service: 'stt', provider: 'vllm', slug: 'vllm', name: 'HOPE vLLM', limitedToTenants: lists.stt, version: 2 }),
    ],
  });

  it('says "Built-in for all tenants" only when every capability is published to every tenant', async () => {
    stub({ rows: published({ llm: [], stt: [] }) });
    renderWithProviders(<BuiltInProviderDetail id="vllm" />);
    expect(await screen.findByText(/Self-hosted · Built-in for all tenants/)).toBeTruthy();
  });

  it('names the tenant count in the header and on each capability of the card', async () => {
    stub({ rows: published({ llm: [NILAVU], stt: [NILAVU] }) });
    renderWithProviders(<BuiltInProviderDetail id="vllm" initialTab="settings" />);
    expect(await screen.findByText(/Self-hosted · Published to 1 tenant/)).toBeTruthy();
    const card = screen.getByText('Published to', { selector: '[data-slot="card-title"]' }).closest('[data-slot="provider-publishing"]') as HTMLElement;
    expect(within(card).getAllByText('1 tenant')).toHaveLength(2);
    cleanup();
    stub({ rows: published({ llm: [NILAVU], stt: [] }) });
    renderWithProviders(<BuiltInProviderDetail id="vllm" />);
    expect(await screen.findByText(/Published to chosen tenants for some capabilities/)).toBeTruthy();
  });

  it('seeds the dialog from the row and writes with the row version, without a read-only dry run', async () => {
    const { calls, headers } = stub({ rows: published({ llm: [NILAVU, KAYAL], stt: [] }) });
    renderWithProviders(<BuiltInProviderDetail id="vllm" initialTab="settings" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change who LLM is published to' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish HOPE vLLM to tenants' });
    const publish = within(dialog).getByRole('group', { name: 'Published to' });
    expect(within(publish).getByRole('radio', { name: 'Only chosen tenants' }).getAttribute('aria-checked')).toBe('true');
    expect((await within(publish).findByRole('checkbox', { name: 'Kayal Health Network' })).getAttribute('aria-checked')).toBe('true');
    expect(patches(calls)).toHaveLength(0);
    fireEvent.click(within(publish).getByRole('checkbox', { name: 'Kayal Health Network' }));
    const apply = await within(dialog).findByRole('button', { name: 'Limit anyway' });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(patches(calls).some((body) => !body.dryRun)).toBe(true));
    const index = patches(calls).findIndex((body) => !body.dryRun);
    expect(patches(calls)[index]).toMatchObject({ limitedToTenants: [NILAVU], dryRun: false, expectedVersion: 5 });
    expect(headers[index]?.get('if-match')).toBe('"5"');
  });
});
