/**
 * TASK-1150 AC-39 — a tenant's own self-hosted models are selectable in the agent model picker, in the
 * BYO group, labelled `Self-hosted · <connection name>`.
 *
 * The catalogue sends one provider entry per connection (TASK-958). For a custom endpoint the vendor
 * name is the literal provider id `openai-compatible`, which tells an author nothing, so the label
 * names the endpoint instead and says what kind of thing it is.
 */
import { useState } from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { CatalogueModel, CatalogueProvider } from '@/shared/catalog';
import { ModelPicker, connectionLabel, fallbackModelOptionLabel, providerOptionLabel } from '../model-picker';

const SELF_HOST_PROVIDER = {
  id: 'byo:llm:lab',
  group: 'byo',
  name: 'openai-compatible',
  providerClass: 'tenant-self-host',
  connectionId: 'conn-lab',
  connectionSlug: 'lab',
  connectionName: 'Research GPU box',
  isDefault: true,
  usable: true,
  reason: null,
  modelCount: 1,
};

const CATALOGUE = {
  providers: [
    {
      id: 'byo:llm:openai',
      group: 'byo',
      name: 'OpenAI',
      providerClass: 'cloud-byo',
      connectionId: 'conn-1',
      connectionSlug: 'openai',
      connectionName: 'Production account',
      isDefault: true,
      usable: true,
      reason: null,
      modelCount: 1,
    },
    SELF_HOST_PROVIDER,
    { id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 1 },
  ],
  models: [
    {
      id: 'm-selfhost',
      slug: 'lab-qwen3',
      name: 'Qwen 3',
      taskType: 'TEXT_GENERATION',
      providerId: 'byo:llm:lab',
      provider: 'openai-compatible',
      providerClass: 'tenant-self-host',
      readiness: 'unknown',
      readinessCheckedAt: null,
      readinessDetail: null,
      usable: true,
      unusableReason: null,
    },
    {
      id: 'm-hope',
      slug: 'lms-gemma',
      name: 'Gemma 4 E2B',
      taskType: 'TEXT_GENERATION',
      providerId: 'hope',
      provider: 'lm-studio',
      providerClass: 'engine-served',
      readiness: 'ready',
      readinessCheckedAt: null,
      readinessDetail: null,
      usable: true,
      unusableReason: null,
    },
  ],
};

function Host({ value: initial = '' }: { value?: string }) {
  const [value, setValue] = useState(initial);
  return <ModelPicker task="TEXT_GENERATION" value={value} onChange={setValue} />;
}

beforeEach(() =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(CATALOGUE), { status: 200, headers: { 'content-type': 'application/json' } })),
  ),
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const providers = CATALOGUE.providers as unknown as CatalogueProvider[];
const models = CATALOGUE.models as unknown as CatalogueModel[];

describe('providerOptionLabel — a custom endpoint is named, not “openai-compatible”', () => {
  it('reads `Self-hosted · <connection name>` with no BYO suffix', () => {
    expect(providerOptionLabel(providers[1]!)).toBe('Self-hosted · Research GPU box');
  });

  it('falls back to the connection slug when the tenant named nothing', () => {
    expect(providerOptionLabel({ ...providers[1]!, connectionName: null })).toBe('Self-hosted · lab');
  });

  it('leaves a cloud vendor as it was', () => {
    expect(providerOptionLabel(providers[0]!)).toBe('OpenAI (BYO)');
  });

  it('keeps the unusable reason on a self-hosted entry, as on any other', () => {
    expect(providerOptionLabel({ ...providers[1]!, usable: false, reason: 'no-enabled-connection' })).toMatch(/^Self-hosted · Research GPU box — /);
  });

  it('does not repeat the connection name in the connection suffix', () => {
    expect(connectionLabel(providers[1]!)).toBeNull();
    expect(connectionLabel(providers[0]!)).toBe('Production account · Default');
  });
});

describe('ModelPicker — self-hosted models (AC-39)', () => {
  it('lists the endpoint among Your endpoints, after the Built-in group (TASK-1166)', async () => {
    renderWithProviders(<Host />);
    fireEvent.click(await screen.findByLabelText('Provider'));

    const labels = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
    expect(labels).toHaveLength(3);
    expect(labels[0]).toBe('Hope provider');
    expect(labels[2]).toBe('Self-hosted · Research GPU box');
  });

  it('offers the endpoint’s models once it is chosen, with no readiness suffix a self-hosted model cannot earn', async () => {
    renderWithProviders(<Host />);
    fireEvent.click(await screen.findByLabelText('Provider'));
    fireEvent.click(await screen.findByRole('option', { name: 'Self-hosted · Research GPU box' }));

    fireEvent.click(await screen.findByLabelText('Model'));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Qwen 3']);
  });

  it('shows the endpoint name on the selected provider when an agent already uses its model', async () => {
    renderWithProviders(<Host value="m-selfhost" />);
    const trigger = await screen.findByLabelText('Provider');
    await waitFor(() => expect(trigger.textContent).toContain('Self-hosted · Research GPU box'));
  });
});

describe('fallbackModelOptionLabel — the fallback list names the endpoint', () => {
  it('appends the connection name, as for any BYO model', () => {
    expect(fallbackModelOptionLabel(models[0]!, providers)).toBe('Qwen 3 · Research GPU box');
  });
});

describe('ModelPicker — accessibility', () => {
  it('has no axe violations with a self-hosted model selected', async () => {
    const { container } = renderWithProviders(<Host value="m-selfhost" />);
    await waitFor(() => expect(screen.getByLabelText('Provider').textContent).toContain('Self-hosted'));
    expect(await axe(container)).toHaveNoViolations();
    expect(within(container).getByLabelText('Model')).toBeDefined();
  });
});
