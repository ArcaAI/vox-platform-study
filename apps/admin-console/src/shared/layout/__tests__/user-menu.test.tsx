import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SafeSession } from '@/shared/auth/hooks';
import { UserMenu } from '../user-menu';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light', setTheme: vi.fn() }) }));
vi.mock('@/shared/auth/hooks', () => ({ usePermissions: () => ({ data: [] }) }));
vi.mock('@/shared/tenant-scope/use-working-tenant-name', () => ({ useWorkingTenantName: () => undefined }));

function session(isElevated: boolean): SafeSession {
  return {
    isElevated,
    workingTenantId: null,
    workingTenantName: null,
    user: { username: 'ada', email: 'ada@example.test' },
  } as unknown as SafeSession;
}

function wrap(node: ReactNode) {
  return <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>;
}

function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Account menu' }), { key: 'Enter' });
}

describe('UserMenu below sm (TASK-1141 AC-3)', () => {
  it('offers the theme toggle inside the menu, visible only below sm', async () => {
    render(wrap(<UserMenu session={session(false)} />));
    openMenu();
    const item = await screen.findByRole('menuitem', { name: 'Toggle theme' });
    expect(item.className).toContain('sm:hidden');
  });

  it('offers the working-tenant control for elevated sessions, visible only below sm', async () => {
    render(wrap(<UserMenu session={session(true)} />));
    openMenu();
    const item = await screen.findByRole('menuitem', { name: /Working tenant/ });
    expect(item.className).toContain('sm:hidden');
  });

  it('never offers the working-tenant control to a non-elevated session', async () => {
    render(wrap(<UserMenu session={session(false)} />));
    openMenu();
    await screen.findByRole('menuitem', { name: 'Log out' });
    expect(screen.queryByRole('menuitem', { name: /Working tenant/ })).toBeNull();
  });
});
