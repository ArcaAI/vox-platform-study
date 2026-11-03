/**
 * TASK-1143 OD-4 — the Live and All consultations tabs on `/consultations`: `?view=live` on the same
 * route, All by default, and Live only for a super admin or a tenant admin (the EFFECTIVE identity).
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { FakeEventSource } from '../../live/__tests__/fake-event-source';
import { liveList, liveSession } from '../../live/__tests__/live-fixtures';
import { ConsultationsScreen } from '../consultations-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () {
    return { width: 800, height: 300, top: 0, left: 0, right: 800, bottom: 300, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});

function sessionOf(roles: string[], overrides: Record<string, unknown> = {}) {
  const elevated = roles.includes('SUPER_ADMIN');
  return {
    user: { id: 'u-1', username: 'u', email: 'u@hope.local', roles, tenantId: elevated ? null : 't-1' },
    isElevated: elevated,
    workingTenantId: elevated ? 't-1' : null,
    workingTenantName: 'Sunrise',
    impersonatingUserId: null,
    impersonatingUsername: null,
    effectiveUser: { id: 'u-1', username: 'u', email: 'u@hope.local', roles, tenantId: elevated ? null : 't-1', departmentId: null },
    effectiveIsElevated: elevated,
    effectiveTenantId: 't-1',
    ...overrides,
  };
}

let session: ReturnType<typeof sessionOf>;
let liveReads = 0;

beforeEach(() => {
  liveReads = 0;
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/auth/session')) return Response.json(session);
      if (url.includes('/api/auth/stream-ticket')) return Response.json({ ticket: 't', expiresAt: 1, scope: 'x' });
      if (url.includes('admin/consultations/live')) {
        liveReads += 1;
        return Response.json(liveList([liveSession()]));
      }
      if (url.includes('admin/consultations/aggregate')) {
        return Response.json({ buckets: [], totals: { total: 0, newVisits: 0, revisits: 0 }, granularity: 'month', refreshedAt: '2026-11-04T00:00:00.000Z' });
      }
      if (url.includes('admin/consultations')) return Response.json({ data: [], count: 0, limit: 25, page: 1 });
      return Response.json({ message: `unexpected ${url}` }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Consultations tabs', () => {
  it.each([
    ['a super admin', ['SUPER_ADMIN']],
    ['a tenant admin', ['TENANT_ADMIN']],
  ])('%s gets both tabs, All consultations by default, and no live read until Live opens', async (_who, roles) => {
    session = sessionOf(roles);
    renderWithProviders(<ConsultationsScreen />);
    expect((await screen.findByRole('tab', { name: 'All consultations' })).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /^Live/ }).getAttribute('aria-selected')).toBe('false');
    expect(liveReads).toBe(0);
  });

  it.each([
    ['a doctor', ['DOCTOR']],
    ['a department admin', ['DEPARTMENT_ADMIN']],
  ])('%s sees no tabs, and ?view=live still shows the list', async (_who, roles) => {
    session = sessionOf(roles);
    renderWithProviders(<ConsultationsScreen />, { searchParams: '?view=live' });
    await screen.findByRole('grid', { name: 'Consultations' });
    expect(screen.queryByRole('tab', { name: /^Live/ })).toBeNull();
    expect(liveReads).toBe(0);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('goes by the effective identity: a super admin impersonating a doctor gets no Live', async () => {
    session = sessionOf(['SUPER_ADMIN'], {
      effectiveUser: { id: 'u-2', username: 'd', email: 'd@hope.local', roles: ['DOCTOR'], tenantId: 't-1', departmentId: null },
      effectiveIsElevated: false,
    });
    renderWithProviders(<ConsultationsScreen />, { searchParams: '?view=live' });
    await screen.findByRole('grid', { name: 'Consultations' });
    expect(screen.queryByRole('tab', { name: /^Live/ })).toBeNull();
  });

  it('?view=live opens the Live view on the same route, with a stream for the working tenant', async () => {
    session = sessionOf(['TENANT_ADMIN']);
    renderWithProviders(<ConsultationsScreen />, { searchParams: '?view=live' });
    expect(await screen.findByRole('rowgroup', { name: /In session/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Live 1' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('grid', { name: 'Consultations' })).toBeNull();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
  });

  it('selecting a tab writes ?view=, and All removes it', async () => {
    session = sessionOf(['TENANT_ADMIN']);
    const updates: string[] = [];
    renderWithProviders(<ConsultationsScreen />, { onUrlUpdate: (event) => updates.push(event.searchParams.toString()) });
    const live = await screen.findByRole('tab', { name: /^Live/ });
    // Radix tabs select on mouse down.
    fireEvent.mouseDown(live, { button: 0 });
    await waitFor(() => expect(updates.at(-1)).toContain('view=live'));
    const all = await screen.findByRole('tab', { name: 'All consultations' });
    fireEvent.mouseDown(all, { button: 0 });
    await waitFor(() => expect(updates.at(-1)).not.toContain('view='));
  });

  it('a super admin with no working tenant: All is the aggregate, Live asks for a tenant', async () => {
    session = sessionOf(['SUPER_ADMIN'], { workingTenantId: null, effectiveTenantId: null });
    const { unmount } = renderWithProviders(<ConsultationsScreen />);
    expect(await screen.findByText(/select a working tenant to browse/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Live/ })).toBeTruthy();
    unmount();

    renderWithProviders(<ConsultationsScreen />, { searchParams: '?view=live' });
    expect(await screen.findByText('Select a working tenant')).toBeTruthy();
    expect(screen.getByText('Live monitoring runs one tenant at a time.')).toBeTruthy();
    expect(liveReads).toBe(0);
  });

  it('has no axe violations on either tab', async () => {
    session = sessionOf(['TENANT_ADMIN']);
    const all = renderWithProviders(<ConsultationsScreen />);
    await screen.findByRole('grid', { name: 'Consultations' });
    expect(await axe(all.container)).toHaveNoViolations();
    all.unmount();

    const live = renderWithProviders(<ConsultationsScreen />, { searchParams: '?view=live' });
    await screen.findByRole('rowgroup', { name: /In session/ });
    expect(await axe(live.container)).toHaveNoViolations();
  });
});
