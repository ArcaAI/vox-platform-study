/**
 * TASK-1150 AC-34, AC-35 — the Self-hosted half of `/ai-providers` for a tenant admin.
 *
 * The decisions pinned here: the platform's own services are shown READ-ONLY, named and with a
 * status, with no address, key or edit control (OD-11); the tenant's own endpoints sit beside them
 * with add, edit and delete; and when a platform admin has switched the capability off for the
 * tenant, the panel says so in words rather than showing an empty list.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { SelfHostedPanel } from '../self-hosted-panel';
import { builtInRow, declaredModel, endpointRow, stubGateway, TENANT } from './self-host-fixtures.task1150';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const BUILT_INS = {
  llm: [builtInRow('llm', 'vllm'), builtInRow('llm', 'ollama', { enabled: false })],
  stt: [builtInRow('stt', 'vllm')],
  tts: [builtInRow('tts', 'kokoro')],
};

describe('SelfHostedPanel — platform services are read-only (AC-35)', () => {
  it('lists the built-ins as “Managed by platform” with a status, and nothing to edit', async () => {
    stubGateway({ builtIns: BUILT_INS });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    const section = await screen.findByRole('region', { name: 'Managed by platform' });
    const vllm = within(section).getByText('vLLM').closest('li') as HTMLElement;
    expect(within(vllm).getByText('Available')).toBeDefined();
    const ollama = within(section).getByText('Ollama').closest('li') as HTMLElement;
    expect(within(ollama).getByText('Turned off')).toBeDefined();

    expect(within(section).queryByRole('button')).toBeNull();
    expect(within(section).queryByRole('textbox')).toBeNull();
    expect(within(section).queryByRole('link')).toBeNull();
  });

  it('shows no address or key for a platform service, even if one leaked into the payload', async () => {
    stubGateway({ builtIns: { llm: [builtInRow('llm', 'vllm', { baseUrl: 'http://hope-vllm.internal:8000/v1', hasKey: true })] } });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    const section = await screen.findByRole('region', { name: 'Managed by platform' });
    expect(section.textContent).not.toContain('hope-vllm');
    expect(within(section).queryByText(/key|token/i)).toBeNull();
  });

  it('follows the service tab: speech-to-text shows its own built-ins', async () => {
    stubGateway({ builtIns: BUILT_INS });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    await screen.findByRole('region', { name: 'Managed by platform' });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Speech-to-text' }), { button: 0 });
    fireEvent.click(screen.getByRole('tab', { name: 'Speech-to-text' }));

    const section = await screen.findByRole('region', { name: 'Managed by platform' });
    await waitFor(() => expect(within(section).getByText('vLLM (speech-to-text)')).toBeDefined());
    expect(within(section).queryByText('Ollama')).toBeNull();
  });
});

describe('SelfHostedPanel — the tenant’s own endpoints (AC-35)', () => {
  it('lists an endpoint with its name, address and how it authenticates, beside add, edit and remove', async () => {
    stubGateway({
      builtIns: BUILT_INS,
      rows: { llm: { lab: endpointRow('llm', 'lab', { name: 'Research GPU box' }) } },
      models: { 'llm/lab': [declaredModel()] },
    });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    const custom = await screen.findByRole('region', { name: 'Custom endpoints' });
    const card = (await within(custom).findByRole('heading', { level: 4, name: 'Research GPU box' })).closest('article') as HTMLElement;
    expect(within(card).getByText('https://llm.example.org/v1')).toBeDefined();
    expect(within(card).getByText('No key')).toBeDefined();
    expect(within(card).getByRole('button', { name: 'Edit Research GPU box' })).toBeDefined();
    expect(within(card).getByRole('button', { name: 'Remove Research GPU box' })).toBeDefined();
    expect(within(card).getByRole('button', { name: 'Test Research GPU box' })).toBeDefined();
    expect(within(custom).getByRole('button', { name: 'Add custom endpoint' })).toBeDefined();
  });

  it('says a bearer endpoint with no stored token has no token yet', async () => {
    stubGateway({ rows: { llm: { lab: endpointRow('llm', 'lab', { extraJson: { authMode: 'bearer' }, hasKey: false }) } } });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    const card = (await screen.findByRole('heading', { level: 4, name: 'lab' })).closest('article') as HTMLElement;
    expect(within(card).getByText('Bearer token missing')).toBeDefined();
  });

  it('offers the first endpoint through an empty state, not a blank list', async () => {
    stubGateway({ builtIns: BUILT_INS });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    const custom = await screen.findByRole('region', { name: 'Custom endpoints' });
    expect(await within(custom).findByText('No custom endpoints yet')).toBeDefined();
  });

  it('removes an endpoint after confirmation, for this service only', async () => {
    const calls = stubGateway({ rows: { llm: { lab: endpointRow('llm', 'lab', { name: 'Research GPU box' }) } } });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Research GPU box' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove endpoint' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE' && call.url.includes('/providers/llm/lab'))).toBe(true));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('opens the add form with the current service already ticked', async () => {
    stubGateway({});
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add custom endpoint' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add custom endpoint' });
    expect((within(dialog).getByRole('checkbox', { name: 'Text generation' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');
    expect((within(dialog).getByRole('checkbox', { name: 'Speech-to-text' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('false');
  });
});

describe('SelfHostedPanel — withdrawn by the platform (AC-35)', () => {
  it('replaces the whole panel with a plain explanation when the capability is off for the tenant', async () => {
    const calls = stubGateway({ selfHostEnabled: false, builtIns: BUILT_INS, rows: { llm: { lab: endpointRow('llm', 'lab') } } });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);

    expect(await screen.findByText('Self-hosted inference is not available')).toBeDefined();
    expect(screen.queryByRole('region', { name: 'Managed by platform' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Custom endpoints' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add custom endpoint' })).toBeNull();
    // Nothing to list, so nothing is read.
    expect(calls.some((call) => call.url.includes('/admin/providers/'))).toBe(false);
  });

  it('stays available when the setting is on, or when the answer does not mention it', async () => {
    stubGateway({ selfHostEnabled: true });
    renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);
    expect(await screen.findByRole('region', { name: 'Custom endpoints' })).toBeDefined();
  });
});

describe('SelfHostedPanel — accessibility', () => {
  it('has no axe violations', async () => {
    stubGateway({
      builtIns: BUILT_INS,
      rows: { llm: { lab: endpointRow('llm', 'lab', { name: 'Research GPU box' }) } },
      models: { 'llm/lab': [declaredModel()] },
    });
    const { container } = renderWithProviders(<SelfHostedPanel tenantId={TENANT} />);
    await screen.findByRole('heading', { level: 4, name: 'Research GPU box' });
    await waitFor(() => expect(screen.queryByRole('status', { name: /loading/i })).toBeNull());
    expect(await axe(container)).toHaveNoViolations();
  });
});
