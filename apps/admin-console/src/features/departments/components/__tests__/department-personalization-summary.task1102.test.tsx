/**
 * TASK-1102 (AC-11, rule 13 "one authoritative editor") — the department's workflow set and house
 * style appear READ-ONLY on the department screen, each with a plain-href deep link to the screen
 * that owns the write. Also: the legacy `dnaWritingStylePromptId` slot is marked deprecated, and
 * hidden when it holds nothing.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { DepartmentPersonalizationSummary } from '../department-personalization-summary';
import { DepartmentPromptConfigPanel } from '../department-prompt-config-panel';
import { installFetchStub, type RecordedCall } from './fetch-stub';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const WF = (overrides: Record<string, unknown>) => ({
  id: 'wa-1',
  tenantId: 'tnt-1',
  scope: 'DEPARTMENT',
  scopeId: 'dep-1',
  paletteKey: 'core',
  workflowDefinitionSlug: 'soap-note',
  selectorTags: [],
  isDefault: true,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  version: 1,
  ...overrides,
});

const HS = (overrides: Record<string, unknown>) => ({
  id: 'hs-1',
  tenantId: 'tnt-1',
  scope: 'DEPARTMENT',
  departmentId: 'dep-1',
  name: 'Cardiology voice',
  isActive: true,
  hasStyleText: true,
  hasRedactionRules: false,
  version: 1,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  createdBy: null,
  updatedBy: null,
  ...overrides,
});

function stub(workflows: unknown[] | 'error', houseStyles: unknown[]): RecordedCall[] {
  return installFetchStub((call) => {
    if (call.method !== 'GET') return undefined;
    if (call.url === '/api/hope/admin/workflow-assignments?paletteKey=core') {
      return workflows === 'error' ? Response.json({ message: 'boom' }, { status: 500 }) : Response.json(workflows);
    }
    if (call.url === '/api/hope/admin/dna-writing-styles/house-styles') return Response.json(houseStyles);
    return undefined;
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DepartmentPersonalizationSummary', () => {
  it('shows a skeleton while loading', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const { container } = renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  it('lists the department workflow set, default first, read-only, with a deep link to the owning screen', async () => {
    stub(
      [
        WF({ id: 'a', workflowDefinitionSlug: 'discharge-note', isDefault: false }),
        WF({ id: 'b', workflowDefinitionSlug: 'soap-note', isDefault: true }),
      ],
      [],
    );
    renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    const items = await screen.findAllByRole('listitem');
    expect(items[0].textContent).toContain('soap-note');
    expect(within(items[0]).getByText('Default')).toBeDefined();
    expect(items[1].textContent).toContain('discharge-note');
    // Read-only: no write control for the set lives here.
    expect(screen.queryByRole('button', { name: /make .* default|remove|add/i })).toBeNull();
    const link = screen.getByRole('link', { name: /manage workflow assignments/i });
    expect(link.getAttribute('href')).toBe('/workflow-studio/assignments');
  });

  it('says the department inherits the hospital set when it has none of its own, and shows that set', async () => {
    stub([WF({ scope: 'TENANT', scopeId: null, workflowDefinitionSlug: 'hospital-note' })], []);
    renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    expect(await screen.findByText(/inherits the hospital workflow set/i)).toBeDefined();
    expect(screen.getByText('hospital-note')).toBeDefined();
  });

  it('shows the active department house style with a deep link to the House styles tab', async () => {
    stub([], [HS({}), HS({ id: 'hs-2', name: 'Old voice', isActive: false })]);
    renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    expect(await screen.findByText('Cardiology voice')).toBeDefined();
    expect(screen.queryByText('Old voice')).toBeNull();
    const link = screen.getByRole('link', { name: /manage house styles/i });
    expect(link.getAttribute('href')).toBe('/dna-writing-styles?tab=house-styles');
  });

  it('falls back to naming the hospital style when the department has no active style', async () => {
    stub([], [HS({ id: 'hs-t', scope: 'TENANT', departmentId: null, name: 'Hospital voice' })]);
    renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    expect(await screen.findByText(/no department house style/i)).toBeDefined();
    expect(screen.getByText('Hospital voice')).toBeDefined();
  });

  it('shows an error state with retry when the workflow set cannot load', async () => {
    stub('error', []);
    renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    expect(await screen.findByRole('button', { name: /retry/i })).toBeDefined();
  });

  it('has zero axe violations', async () => {
    stub([WF({})], [HS({})]);
    const { container } = renderWithProviders(<DepartmentPersonalizationSummary departmentId="dep-1" />);
    await screen.findByText('Cardiology voice');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('DepartmentPromptConfigPanel — dnaWritingStylePromptId deprecation', () => {
  function stubDepartment(dnaPromptId: string | undefined) {
    installFetchStub((call) => {
      if (call.method !== 'GET') return undefined;
      if (call.url === '/api/hope/admin/departments/dep-1') {
        return Response.json(
          { id: 'dep-1', name: 'Cardiology', isRootDepartment: true, createdAt: '', updatedAt: '', version: 3, dnaWritingStylePromptId: dnaPromptId },
          { headers: { etag: '"3"' } },
        );
      }
      if (call.url.startsWith('/api/hope/admin/prompt-templates'))
        return Response.json({ data: [{ id: 'pt-1', name: 'Legacy DNA prompt' }], count: 1 });
      return undefined;
    });
  }

  it('keeps the legacy slot visible but marked deprecated, pointing at House styles, when it still holds a value', async () => {
    stubDepartment('pt-1');
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    expect(await screen.findByText('Deprecated')).toBeDefined();
    const link = screen.getByRole('link', { name: /house styles/i });
    expect(link.getAttribute('href')).toBe('/dna-writing-styles?tab=house-styles');
    expect(screen.getByRole('combobox', { name: /DNA writing-style/ })).toBeDefined();
  });

  it('hides the legacy slot when it holds no value', async () => {
    stubDepartment(undefined);
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    await screen.findByRole('combobox', { name: 'Pre-summary' });
    expect(screen.queryByRole('combobox', { name: /DNA writing-style/ })).toBeNull();
    expect(screen.queryByText('Deprecated')).toBeNull();
  });
});
