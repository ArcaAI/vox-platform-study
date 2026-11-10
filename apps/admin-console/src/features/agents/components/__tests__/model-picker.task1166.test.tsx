/**
 * TASK-1166 W5-C2 (AC-C, D-3) — the agent model picker groups its options Built-in / Your providers, and a built-in model the plan leaves
 * out or the hospital switched off is listed, disabled, with the reason.
 */
import { useState } from 'react';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ModelPicker, isModelBlocked } from '../model-picker';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function model(id: string, name: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    slug: id,
    name,
    description: null,
    taskType: 'TEXT_GENERATION',
    providerId: 'hope',
    provider: 'vllm',
    providerClass: 'platform-self-host',
    readiness: 'ready',
    readinessCheckedAt: null,
    readinessDetail: null,
    usable: true,
    unusableReason: null,
    notInPlan: false,
    optedOut: false,
    ...patch,
  };
}

const CATALOGUE = {
  providers: [
    { id: 'byo:llm:lab', group: 'byo', name: 'openai-compatible', providerClass: 'tenant-self-host', connectionId: 'c-1', connectionSlug: 'lab', connectionName: 'Nilavu GPU server', isDefault: true, usable: true, reason: null, modelCount: 1 },
    { id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 4 },
  ],
  models: [
    model('m-ok', 'medgemma-7b-q4'),
    model('m-plan', 'qwen3-32b-awq', { usable: false, unusableReason: 'not-in-plan', notInPlan: true }),
    model('m-off', 'gemma-4-e2b-it-qat', { usable: false, unusableReason: 'model-opted-out', optedOut: true }),
    model('m-down', 'whisper-pending', { usable: false, unusableReason: 'weights-not-available' }),
    model('m-lab', 'nilavu-med-14b', { providerId: 'byo:llm:lab', provider: 'openai-compatible', providerClass: 'tenant-self-host' }),
  ],
};

function Host({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <ModelPicker task="TEXT_GENERATION" value={value} onChange={setValue} />;
}

function stubCatalogue() {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => (String(input).includes('ai-models/catalogue') ? Response.json(CATALOGUE) : Response.json(null))));
}

describe('ModelPicker — Built-in / Your providers (TASK-1166)', () => {
  it('groups the providers Built-in first, then Your providers', async () => {
    stubCatalogue();
    renderWithProviders(<Host />);
    fireEvent.click(await screen.findByLabelText('Provider'));
    const builtIn = await screen.findByRole('group', { name: 'Built-in' });
    const yours = screen.getByRole('group', { name: 'Your providers' });
    expect(within(builtIn).getByRole('option', { name: 'Hope provider' })).toBeTruthy();
    expect(within(yours).getByRole('option', { name: 'Self-hosted · Nilavu GPU server' })).toBeTruthy();
    expect(builtIn.compareDocumentPosition(yours) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lists "Not in your plan" and switched-off models disabled, each with its reason; others stay selectable', async () => {
    stubCatalogue();
    renderWithProviders(<Host initial="m-ok" />);
    fireEvent.click(await screen.findByLabelText('Model'));
    const plan = await screen.findByRole('option', { name: /qwen3-32b-awq/ });
    expect(plan.textContent).toContain('Not in your plan');
    expect(plan.getAttribute('aria-disabled')).toBe('true');
    const off = screen.getByRole('option', { name: /gemma-4-e2b-it-qat/ });
    expect(off.textContent).toContain('switched off for your hospital');
    expect(off.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('option', { name: /medgemma-7b-q4/ }).getAttribute('aria-disabled')).toBeNull();
  });

  it('shows each model\'s status: readiness for built-in, the reason when it cannot serve', async () => {
    stubCatalogue();
    renderWithProviders(<Host initial="m-ok" />);
    fireEvent.click(await screen.findByLabelText('Model'));
    expect((await screen.findByRole('option', { name: /medgemma-7b-q4/ })).textContent).toContain('Ready');
    expect(screen.getByRole('option', { name: /whisper-pending/ }).textContent).toContain('model weights are not available yet');
  });

  it('keeps an already-chosen model that was since switched off selectable, so the form does not lose it', async () => {
    stubCatalogue();
    renderWithProviders(<Host initial="m-off" />);
    fireEvent.click(await screen.findByLabelText('Model'));
    expect((await screen.findByRole('option', { name: /gemma-4-e2b-it-qat/ })).getAttribute('aria-disabled')).toBeNull();
  });

  it('isModelBlocked is true for the flags and for their reason tokens only', () => {
    expect(isModelBlocked(model('x', 'x') as never)).toBe(false);
    expect(isModelBlocked(model('x', 'x', { notInPlan: true }) as never)).toBe(true);
    expect(isModelBlocked(model('x', 'x', { optedOut: true }) as never)).toBe(true);
    expect(isModelBlocked(model('x', 'x', { usable: false, unusableReason: 'provider-opted-out' }) as never)).toBe(true);
    expect(isModelBlocked(model('x', 'x', { usable: false, unusableReason: 'weights-not-available' }) as never)).toBe(false);
  });

  it('has no axe violations, closed and with the model list open', async () => {
    stubCatalogue();
    const { container } = renderWithProviders(<Host initial="m-ok" />);
    await screen.findByLabelText('Model');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByLabelText('Model'));
    await screen.findByRole('option', { name: /qwen3-32b-awq/ });
    expect(await axe(await screen.findByRole('listbox'))).toHaveNoViolations();
  });
});
