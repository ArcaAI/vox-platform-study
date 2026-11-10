/**
 * TASK-1168 AC-17 (OD-6) — Model weights and Deployment repository live on their own Platform Ops page,
 * `/platform-credentials`, reusing the credential cards that were the Providers "Platform services" tab.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { PlatformCredentialsScreen } from '../platform-credentials-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlatformCredentialsScreen (TASK-1168 AC-17)', () => {
  it('shows the Model weights and Deployment repository sections under one page heading', async () => {
    stubProviderFetch();
    renderWithProviders(<PlatformCredentialsScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'Platform credentials' })).toBeDefined();
    expect(screen.getByRole('region', { name: 'Model weights' })).toBeDefined();
    const deployment = screen.getByRole('region', { name: 'Deployment repository (GitLab)' });
    // The old `/ai-providers#deployment-repository` anchor still names this section.
    expect(deployment.querySelector('#deployment-repository')).not.toBeNull();
  });
});
