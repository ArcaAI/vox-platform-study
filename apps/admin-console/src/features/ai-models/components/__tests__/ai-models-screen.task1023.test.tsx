/**
 * TASK-1023 (C2) — the AI-models screen is access-driven: a platform admin gets the management grid, every other admin a
 * read-only registry view (no write controls, no Jobs, no row actions, no bucket paths).
 */

import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { AiModelsScreen } from '../ai-models-screen';
import { PLATFORM_ADMIN_SESSION, TENANT_ADMIN_SESSION, envelope, modelWith, stubFetch } from './fixtures.task1019';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CATALOGUE = {
  providers: [{ id: 'hope', group: 'hope', name: 'Hope', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 1 }],
  models: [
    {
      id: 'c-1',
      slug: 'whisper-ml-en',
      name: 'Whisper ML-EN',
      description: null,
      taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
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
    },
  ],
};

function routes(canManage: boolean) {
  return stubFetch((url) => {
    if (url === '/api/auth/session') return Response.json(canManage ? PLATFORM_ADMIN_SESSION : TENANT_ADMIN_SESSION);
    if (url.includes('admin/ai-models/access')) return Response.json({ canManage, tenantManagementEnabled: false });
    if (url.includes('admin/ai-models/catalogue')) return Response.json(CATALOGUE);
    if (url.includes('admin/ai-models/opt-outs')) return Response.json([]);
    if (url.includes('admin/ai-models/jobs')) return Response.json([]);
    if (url.includes('admin/ai-models/inventory')) return Response.json(null);
    if (url.includes('admin/ai-models/list')) return Response.json(envelope([modelWith('m-1', 'Whisper ML-EN', 'SERVING')]));
    return Response.json({});
  });
}

describe('AiModelsScreen — access driven (TASK-1023)', () => {
  it('shows a skeleton, not the grid, while access loads', () => {
    stubFetch(() => new Promise<Response>(() => {}));
    renderWithProviders(<AiModelsScreen />);
    expect(screen.getByTestId('ai-models-skeleton')).toBeDefined();
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('renders the tenant Models view for a non-manager: no write buttons, no Jobs, no row actions, no bucket paths', async () => {
    const calls = routes(false);
    renderWithProviders(<AiModelsScreen />);

    expect(await screen.findByText('Whisper ML-EN')).toBeDefined();
    expect(screen.getByRole('heading', { level: 1, name: 'Models' })).toBeDefined();
    expect(screen.getByText('whisper-ml-en')).toBeDefined();
    expect(within(screen.getByRole('table', { name: 'Built-in models' })).getByText('Speech-to-text')).toBeDefined();
    expect(screen.getByText('Available')).toBeDefined();

    expect(screen.queryByRole('button', { name: /register model/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /download jobs/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /run inventory/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^edit /i })).toBeNull();
    expect(screen.queryByRole('button', { name: /unregister/i })).toBeNull();
    expect(screen.queryByText(/mnt\/models-bucket/)).toBeNull();

    const urls = calls.map((call) => call.url);
    expect(urls.some((url) => url.includes('admin/ai-models/catalogue'))).toBe(true);
    expect(urls.some((url) => url.includes('admin/ai-models/list'))).toBe(false);
    expect(urls.some((url) => url.includes('admin/ai-models/jobs'))).toBe(false);
  });

  it('renders the full management grid for a manager, from the list route', async () => {
    const calls = routes(true);
    renderWithProviders(<AiModelsScreen />);

    expect(await screen.findByRole('button', { name: /register model/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /download jobs/i })).toBeDefined();
    expect(await screen.findByRole('button', { name: 'Edit Whisper ML-EN' })).toBeDefined();
    const urls = calls.map((call) => call.url);
    expect(urls.some((url) => url.includes('admin/ai-models/list'))).toBe(true);
  });

  it('has no axe violations in the tenant Models view', async () => {
    routes(false);
    const { container } = renderWithProviders(<AiModelsScreen />);
    await screen.findByText('Whisper ML-EN');
    await waitFor(async () => expect((await axe(container)).violations).toHaveLength(0));
  });
});

