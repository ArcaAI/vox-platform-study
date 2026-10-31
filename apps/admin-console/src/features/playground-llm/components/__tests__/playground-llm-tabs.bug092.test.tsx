/**
 * BUG-092 — the LLM Playground tab strip must highlight the tab whose panel is showing
 * (seen on the dev cluster 2026-10-31: "Guardrails" highlighted while NER was visible).
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { PlaygroundLlmScreen } from '../playground-llm-screen';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/playground/llm',
}));

const USER = { id: 'u-1', username: 'root', email: 'root@hope.local', roles: ['SUPER_ADMIN'], tenantId: null };
const SESSION = {
  user: USER,
  isElevated: true,
  workingTenantId: 't-1',
  workingTenantName: 'Sunrise Medical Group',
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { ...USER, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: 't-1',
};

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if (path === '/api/auth/session') return Response.json(SESSION);
      return Response.json([]);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TABS = [
  { name: 'Text generation', panel: /Prompt/ },
  { name: 'Guardrails', panel: undefined },
  { name: 'NER', panel: undefined },
] as const;

describe('BUG-092: LLM Playground tab strip', () => {
  it.each(TABS.map((tab) => [tab.name]))('highlights exactly the %s trigger, and it controls the visible panel', async (name) => {
    renderWithProviders(<PlaygroundLlmScreen />);
    const trigger = await screen.findByRole('tab', { name });
    // Radix activates a tab on mouse-down, not click.
    fireEvent.mouseDown(trigger, { button: 0, ctrlKey: false });

    await waitFor(() => expect(trigger.getAttribute('data-state')).toBe('active'));
    const active = screen.getAllByRole('tab').filter((tab) => tab.getAttribute('data-state') === 'active');
    expect(active.map((tab) => tab.textContent)).toEqual([name]);

    const visible = screen.getAllByRole('tabpanel').filter((panel) => panel.getAttribute('data-state') === 'active');
    expect(visible).toHaveLength(1);
    expect(visible[0]?.getAttribute('aria-labelledby')).toBe(trigger.id);
    expect(trigger.getAttribute('aria-controls')).toBe(visible[0]?.id);
  });
});
