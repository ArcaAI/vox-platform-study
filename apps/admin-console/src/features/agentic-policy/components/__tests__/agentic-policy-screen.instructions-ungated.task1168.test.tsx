/**
 * TASK-1168 OD-14 (owner, 2026-11-10): the Instructions tab is NOT behind
 * `console.agenticPolicy.enabled`. On the retired `/ai-services` it had no gate, so it keeps none:
 * with the gate off, Agentic policy shows Instructions only. The three policy-editing tabs stay
 * behind the gate.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { AgenticPolicyScreen } from '../agentic-policy-screen';

const SESSION = {
  user: { id: 'u-1', username: 'super_admin', email: 'admin@arca.ai', roles: ['SUPER_ADMIN'] },
  isElevated: true,
  workingTenantId: 'tnt-1' as string | null,
  workingTenantName: 'Sunrise Medical Group' as string | null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'super_admin', email: 'admin@arca.ai', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: 'tnt-1' as string | null,
};

function stubFetch(agenticPolicyEnabled: boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test');
      if (String(input) === '/api/auth/session') return Response.json(SESSION);
      if (url.pathname === '/api/hope/admin/settings/features/effective') {
        return Response.json({ items: [{ key: 'console.agenticPolicy.enabled', value: agenticPolicyEnabled, sourceScope: 'default' }] });
      }
      // Bodies are not under test here: keep every panel's own request pending.
      return new Promise<Response>(() => {});
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgenticPolicyScreen — Instructions is ungated (TASK-1168 OD-14)', () => {
  it('shows only the Instructions tab, selected, when the agentic-policy gate is off', async () => {
    stubFetch(false);
    renderWithProviders(<AgenticPolicyScreen />);
    const instructions = await screen.findByRole('tab', { name: 'Instructions' });
    expect(instructions.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Global default' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Engine kill-switch' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Agentic context' })).toBeNull();
  });

  it('shows all four tabs when the gate is on', async () => {
    stubFetch(true);
    renderWithProviders(<AgenticPolicyScreen />);
    expect(await screen.findByRole('tab', { name: 'Global default' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Engine kill-switch' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Agentic context' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Instructions' })).toBeDefined();
  });
});
