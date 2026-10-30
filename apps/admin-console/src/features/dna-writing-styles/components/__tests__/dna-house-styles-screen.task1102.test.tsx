/** TASK-1102 — the House styles tab is reachable from the DNA writing styles screen (`?tab=house-styles`). */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { DnaWritingStylesScreen } from '../dna-writing-styles-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const SESSION = {
  user: { id: 'u-1', username: 'g_admin', email: 'g@hope.local', roles: ['SUPER_ADMIN'] },
  isElevated: true,
  workingTenantId: 'tnt-1',
  workingTenantName: 'Sunrise Medical Group',
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'g_admin', email: 'g@hope.local', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: 'tnt-1',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DnaWritingStylesScreen — House styles tab (TASK-1102)', () => {
  it('offers a House styles tab and renders the hospital / department styles under it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === '/api/auth/session') return Response.json(SESSION);
        if (url === '/api/hope/admin/dna-writing-styles/house-styles') {
          return Response.json([
            {
              id: 'hs-1',
              tenantId: 'tnt-1',
              scope: 'TENANT',
              departmentId: null,
              name: 'Hospital voice',
              isActive: true,
              hasStyleText: true,
              hasRedactionRules: false,
              version: 1,
              createdAt: '2026-10-01T00:00:00.000Z',
              updatedAt: '2026-10-01T00:00:00.000Z',
              createdBy: null,
              updatedBy: null,
            },
          ]);
        }
        if (url.startsWith('/api/hope/admin/departments')) return Response.json([]);
        if (url.startsWith('/api/hope/admin/dna-writing-styles/dashboard')) {
          return Response.json({ usersWithStyle: 0, avgVersions: 0, recentActivity: { dailyCounts: [], latest: [], total: 0, windowDays: 30 } });
        }
        if (url.startsWith('/api/hope/admin/dna-writing-styles')) return Response.json({ data: [], count: 0, limit: 25, page: 1 });
        return Response.json([]);
      }),
    );
    renderWithProviders(<DnaWritingStylesScreen />, { searchParams: '?tab=house-styles' });
    expect(await screen.findByRole('tab', { name: 'House styles' })).toBeDefined();
    expect(await screen.findByText('Hospital voice')).toBeDefined();
  });
});
