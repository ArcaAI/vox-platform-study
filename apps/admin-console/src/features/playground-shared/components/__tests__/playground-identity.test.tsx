/**
 * TASK-1109 — the identity chip every PlaygroundFrame header pins: a
 * skeleton until the session resolves, then PersonaControl. It replaced the
 * layout-level PlaygroundPersonaBar once all five screens moved to the frame.
 */

import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { PlaygroundIdentity } from '../playground-identity';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const USER = { id: 'admin-1', username: 'alice-admin', email: 'alice@hope.test', roles: ['SUPER_ADMIN'], tenantId: null };

function stubSessionFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = url.includes('/api/auth/session')
        ? {
            user: USER,
            isElevated: true,
            workingTenantId: null,
            workingTenantName: null,
            impersonatingUserId: null,
            impersonatingUsername: null,
            effectiveUser: USER,
            effectiveIsElevated: true,
            effectiveTenantId: null,
          }
        : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
}

describe('PlaygroundIdentity', () => {
  it('shows a skeleton before the session loads', () => {
    stubSessionFetch();
    const { container } = renderWithProviders(<PlaygroundIdentity />);
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  it('renders PersonaControl once the session resolves', async () => {
    stubSessionFetch();
    renderWithProviders(<PlaygroundIdentity />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /acting as yourself/i })).toBeDefined();
    });
    expect(screen.getByText(/under alice-admin/i)).toBeDefined();
  });
});
