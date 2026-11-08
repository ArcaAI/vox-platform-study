/**
 * TASK-1166 W5-C2 (AC-C7) — the plan editor: "Built-in models limited to this plan" is a read-only list that links to Model registry, and the
 * two free-text model/provider entitlements are replaced — the cloud speech-to-text capacity is a per-provider table (providers chosen from
 * the registered ones), and the model tier is chosen from the documented tiers instead of typed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { PlanEntitlement } from '../../api/types';
import { PlanEditDialog } from '../plan-edit-dialog';
import { quotasFromRows, rowsFromQuotas } from '../plan-provider-quotas';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PLAN: PlanEntitlement = {
  id: 'pe-3',
  plan: 'ENTERPRISE',
  maxUsers: null,
  maxDepartments: null,
  maxPromptTemplates: null,
  maxApiKeys: null,
  maxWorkflowDefinitions: null,
  maxAiProviderConnections: null,
  storageQuotaBytes: null,
  maxConcurrentSessions: null,
  monthlyConsultations: null,
  monthlyTranscriptionMinutes: null,
  monthlySummaries: null,
  monthlyWorkflowInvocations: null,
  monthlySttSessionSeconds: null,
  monthlyLlmTokens: null,
  monthlyTtsCharacters: null,
  monthlyNlpTextUnits: null,
  monthlyEmbeddingTokens: null,
  modelTier: 'full',
  rateLimitTier: 'elevated',
  sttProviderQuotas: { sarvam: { requestsPerMinute: 100, maxConcurrentStreams: 20 } },
  version: 7,
} as PlanEntitlement;

const SYSTEM = '00000000-0000-0000-0000-000000000000';

function model(slug: string, patch: Record<string, unknown> = {}) {
  return { id: slug, name: slug, slug, taskType: 'TEXT_GENERATION', provider: 'vllm', servedBy: 'vllm', resourceStatus: 'ENABLED', availability: 'AVAILABLE', ...patch };
}

interface Options {
  models?: unknown;
  providers?: unknown[];
  plan?: PlanEntitlement;
}

function stub(options: Options = {}) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.endsWith('/admin/entitlements/plans/ENTERPRISE') && method === 'GET') return Response.json(options.plan ?? PLAN);
      if (url.endsWith('/admin/entitlements/plans/ENTERPRISE') && method === 'PATCH') return Response.json({ ...PLAN, version: 8 });
      if (url.includes('admin/providers/stt')) return Response.json(options.providers ?? []);
      if (url.includes('admin/providers/')) return Response.json([]);
      if (url.endsWith('/admin/ai-models')) return Response.json(options.models ?? []);
      return Response.json(null);
    }),
  );
  return calls;
}

const sarvam = { id: 'c-sarvam', tenantId: SYSTEM, service: 'stt', slug: 'sarvam', provider: 'sarvam', name: 'Sarvam', managedBy: 'platform', enabled: true, healthStatus: 'HEALTHY' };
const deepgram = { id: 'c-dg', tenantId: SYSTEM, service: 'stt', slug: 'deepgram', provider: 'deepgram', name: 'Deepgram', managedBy: 'platform', enabled: true, healthStatus: 'HEALTHY' };

async function open() {
  renderWithProviders(<PlanEditDialog plan="ENTERPRISE" onOpenChange={() => {}} />);
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByLabelText('Max users');
  return dialog;
}

describe('PlanEditDialog — built-in models limited to this plan', () => {
  it('lists the models limited to the plan, read-only, linking to Model registry, and counts the rest', async () => {
    stub({
      models: [
        model('qwen3-32b-awq', { limitedToPlans: ['PRO', 'ENTERPRISE'], provider: 'HOPE vLLM' }),
        model('claude-sonnet-5-5', { limitedToPlans: ['ENTERPRISE'], provider: 'Anthropic', resourceStatus: 'DISABLED' }),
        model('medgemma-7b-q4', { limitedToPlans: [] }),
        model('gpt-4.1', { limitedToPlans: ['STARTER'] }),
      ],
    });
    const dialog = await open();
    const table = await within(dialog).findByRole('table', { name: 'Built-in models limited to this plan' });
    const qwen = within(table).getByRole('link', { name: 'qwen3-32b-awq' });
    expect(qwen.getAttribute('href')).toBe('/ai-models');
    const rows = within(table).getAllByRole('row');
    expect(rows[1]?.textContent).toContain('Clinical Pro');
    expect(rows[2]?.textContent).toContain('Only this plan');
    expect(rows[2]?.textContent).toContain('Off');
    expect(within(table).queryByText('gpt-4.1')).toBeNull();
    expect(within(dialog).getByText(/2 more built-in models are open to every plan/)).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Open Model registry' }).getAttribute('href')).toBe('/ai-models');
    // Read-only: no input or switch is offered inside the section.
    expect(within(table).queryByRole('textbox')).toBeNull();
    expect(within(table).queryByRole('switch')).toBeNull();
  });

  it('says no model is limited to the plan when the gateway reports availability and none is', async () => {
    stub({ models: [model('a', { limitedToPlans: [] }), model('b', { limitedToPlans: ['STARTER'] })] });
    const dialog = await open();
    expect(await within(dialog).findByText(/No built-in model is limited to this plan/)).toBeTruthy();
  });

  it('does not claim "none limited" when the gateway does not report the plans at all', async () => {
    stub({ models: [model('a'), model('b')] });
    const dialog = await open();
    expect(await within(dialog).findByText(/does not report which plans each model is limited to yet/)).toBeTruthy();
    expect(within(dialog).queryByText(/No built-in model is limited/)).toBeNull();
  });

  it('shows a skeleton while loading and an error when the models cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/admin/entitlements/plans/ENTERPRISE')) return Response.json(PLAN);
        if (url.endsWith('/admin/ai-models')) return Response.json({ message: 'nope' }, { status: 500 });
        return Response.json([]);
      }),
    );
    const dialog = await open();
    expect((await within(dialog).findByText('Could not read the built-in models.')).getAttribute('role')).toBe('alert');
  });
});

describe('PlanEditDialog — no free-text provider or model entitlement', () => {
  it('shows the cloud speech-to-text capacity as a table keyed by the registered provider, not a JSON document', async () => {
    stub({ providers: [sarvam, deepgram] });
    const dialog = await open();
    const table = await within(dialog).findByRole('table', { name: 'Cloud speech-to-text capacity, per provider' });
    expect(within(table).getAllByText('Sarvam').length).toBeGreaterThan(0);
    expect((within(table).getByLabelText('Batch requests / min for Sarvam') as HTMLInputElement).value).toBe('100');
    expect((within(table).getByLabelText('Live streams for Sarvam') as HTMLInputElement).value).toBe('20');
    expect(within(dialog).queryByLabelText('Cloud ASR capacity (per provider)')).toBeNull();
  });

  it('adds only a registered provider, then saves the capacity with its numbers', async () => {
    const calls = stub({ providers: [sarvam, deepgram] });
    const dialog = await open();
    await within(dialog).findByRole('table', { name: /Cloud speech-to-text capacity/ });
    fireEvent.click(within(dialog).getByRole('combobox', { name: 'Add a provider' }));
    expect(screen.queryByRole('option', { name: 'Sarvam' })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: 'Deepgram' }));
    fireEvent.change(await within(dialog).findByLabelText('Live streams for Deepgram'), { target: { value: '5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
      sttProviderQuotas: { sarvam: { requestsPerMinute: 100, maxConcurrentStreams: 20 }, deepgram: { maxConcurrentStreams: 5 } },
      expectedVersion: 7,
    });
  });

  it('removing the last row clears the plan default (null), and a bad number is refused with its provider named', async () => {
    const calls = stub({ providers: [sarvam] });
    const dialog = await open();
    fireEvent.change(await within(dialog).findByLabelText('Live streams for Sarvam'), { target: { value: '-2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Live streams for sarvam must be a whole number');
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: /Remove\s+Sarvam/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({ sttProviderQuotas: null });
  });

  it('points to Providers when no cloud speech-to-text provider is registered and the plan holds no capacity', async () => {
    stub({ providers: [], plan: { ...PLAN, sttProviderQuotas: null } });
    const dialog = await open();
    expect(await within(dialog).findByText('No cloud speech-to-text provider is registered.')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Open Providers' }).getAttribute('href')).toBe('/ai-providers');
  });

  it('keeps a stored provider row visible, marked not registered, when the registry no longer lists it', async () => {
    stub({ providers: [] });
    const dialog = await open();
    expect((await within(dialog).findAllByText(/sarvam \(not registered\)/)).length).toBeGreaterThan(0);
  });

  it('chooses the model tier from the documented tiers, keeping a tier the plan already holds', async () => {
    const calls = stub();
    const dialog = await open();
    const tier = within(dialog).getByRole('combobox', { name: 'Model tier' });
    expect(tier.textContent).toBe('Full');
    fireEvent.click(tier);
    expect(await screen.findByRole('option', { name: 'Base' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Full + custom' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Base' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({ modelTier: 'base' });
  });

  it('has no axe violations', async () => {
    stub({ providers: [sarvam], models: [model('qwen3-32b-awq', { limitedToPlans: ['ENTERPRISE'] })] });
    const dialog = await open();
    await within(dialog).findByRole('table', { name: 'Built-in models limited to this plan' });
    await within(dialog).findByRole('table', { name: /Cloud speech-to-text capacity/ });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

describe('quota rows', () => {
  it('round-trips the stored map and treats blank limits as no limit', () => {
    const rows = rowsFromQuotas({ sarvam: { requestsPerMinute: 100, maxConcurrentStreams: null } });
    expect(rows).toEqual([{ provider: 'sarvam', requestsPerMinute: '100', maxConcurrentStreams: '' }]);
    expect(quotasFromRows(rows)).toEqual({ quotas: { sarvam: { requestsPerMinute: 100 } }, error: null });
    expect(quotasFromRows([])).toEqual({ quotas: null, error: null });
    expect(quotasFromRows([{ provider: 'x', requestsPerMinute: '1.5', maxConcurrentStreams: '' }]).error).toContain('whole number');
  });
});
