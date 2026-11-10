/**
 * TASK-1168 (OD-9, AC-15) — the Instructions panel moved from the retired `/ai-services` into
 * Agentic policy as its own tab. These cases moved with it from `ai-services-screen.test.tsx`.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { AgenticInstructions } from '../../api';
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

const INSTRUCTIONS: AgenticInstructions = {
  tenantId: 'tnt-1',
  policySource: 'tenant',
  promptTier: {
    template: 'SOAP',
    promptId: 'prm-1042',
    resolvedFrom: 'department',
    departmentId: 'dep-7',
    promptType: 'new-patient',
  },
  judgePrompt: {
    instrument: 'PDSQI-9',
    version: '1.0.0',
    promptHash: 'sha256:abc123def456',
    source: 'epic-open-source/evaluation-instruments',
    license: 'Apache-2.0',
    paperDoi: '10.1093/jamia/ocaf068',
    rubricDimensions: ['accurate', 'thorough', 'useful'],
    editable: false,
  },
  sensorThresholds: {
    entityFaithfulnessThreshold: 1,
    coverageThreshold: 0.8,
    citationPresenceThreshold: 1,
    numericDoseThreshold: 1,
    groundednessThreshold: 0.8,
  },
  safetyCriteria: [
    { key: 'safety', label: 'Content-safety guardrail', enabled: true, detail: 'lmstudio / llama-guard-3-8b' },
    { key: 'phi', label: 'PHI redaction', enabled: false, detail: null },
  ],
};

function stubFetch({ session = SESSION, instructions }: { session?: typeof SESSION; instructions?: Response } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test');
      if (String(input) === '/api/auth/session') return Response.json(session);
      // TASK-1168 OD-14: the screen reads the gate itself; on keeps the four-tab layout under test.
      if (String(input) === '/api/hope/admin/settings/features/effective') {
        return Response.json({ items: [{ key: 'console.agenticPolicy.enabled', value: true, sourceScope: 'default' }] });
      }
      if (url.pathname === '/api/hope/admin/agentic/instructions') return instructions ?? Response.json(INSTRUCTIONS);
      if (url.pathname === '/api/hope/admin/harness/policy/global') return new Promise<Response>(() => {});
      throw new Error(`Unhandled fetch: ${String(input)}`);
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgenticPolicyScreen — Instructions tab (TASK-1168)', () => {
  it('offers an Instructions tab next to the other three', async () => {
    stubFetch();
    renderWithProviders(<AgenticPolicyScreen />);
    expect(await screen.findByRole('tab', { name: 'Instructions' })).toBeDefined();
  });

  it('opens on the tab from ?tab=instructions (the /ai-services redirect target) and renders the instruction set', async () => {
    stubFetch();
    renderWithProviders(<AgenticPolicyScreen />, { searchParams: '?tab=instructions' });
    await screen.findByText('SOAP');
    const panel = screen.getByRole('region', { name: 'Agentic instruction set' });
    expect(within(panel).getByText('department')).toBeDefined();
    expect(within(panel).getByText('PDSQI-9')).toBeDefined();
    expect(within(panel).getByText('sha256:abc123def456')).toBeDefined();
    expect(within(panel).getByText('coverageThreshold')).toBeDefined();
    expect(within(panel).getByText('Content-safety guardrail')).toBeDefined();
    expect(within(panel).getByText('PHI redaction')).toBeDefined();
  });

  it('gates the tab behind the working-tenant empty state when no tenant is selected', async () => {
    stubFetch({ session: { ...SESSION, workingTenantId: null, workingTenantName: null, effectiveTenantId: null } });
    renderWithProviders(<AgenticPolicyScreen />, { searchParams: '?tab=instructions' });
    expect(await screen.findByText('Select a working tenant')).toBeDefined();
    expect(screen.queryByRole('region', { name: 'Agentic instruction set' })).toBeNull();
  });

  it('surfaces an error state when the instructions read fails', async () => {
    stubFetch({ instructions: Response.json({ message: 'instructions unavailable' }, { status: 503 }) });
    renderWithProviders(<AgenticPolicyScreen />, { searchParams: '?tab=instructions' });
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByText('instructions unavailable')).toBeDefined();
  });

  it('has no axe violations on the Instructions tab', async () => {
    stubFetch();
    const { container } = renderWithProviders(<AgenticPolicyScreen />, { searchParams: '?tab=instructions' });
    await screen.findByText('SOAP');
    expect(await axe(container)).toHaveNoViolations();
  });
});

