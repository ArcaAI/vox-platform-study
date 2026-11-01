/**
 * TASK-1101 (L5) — the department "Note generation trigger" field: three options, current value from
 * `summaryTrigger` (absent = inherit), saved on PATCH :id/summary-trigger with If-Match, 412 handled.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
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

async function nativeSelect(): Promise<HTMLSelectElement> {
  await screen.findByRole('combobox', { name: /note generation trigger/i });
  return document.querySelector('select[name="summaryTrigger"]') as HTMLSelectElement;
}

function choose(select: HTMLSelectElement, value: string) {
  fireEvent.change(select, { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: /save note generation trigger/i }));
}

const PATH = '/api/hope/admin/departments/dep-1/summary-trigger';

function stub(summaryTrigger: string | undefined, patch?: (call: RecordedCall) => Response) {
  return installFetchStub((call) => {
    if (call.method === 'PATCH' && call.url === PATH && patch) return patch(call);
    if (call.method !== 'GET') return undefined;
    if (call.url === '/api/hope/admin/departments/dep-1')
      return Response.json(
        { id: 'dep-1', name: 'Cardiology', isRootDepartment: true, createdAt: '', updatedAt: '', version: 3, summaryTrigger },
        { headers: { etag: '"3"' } },
      );
    if (call.url.startsWith('/api/hope/admin/prompt-templates')) return Response.json({ data: [], count: 0 });
    return undefined;
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Department note generation trigger field', () => {
  it('treats an explicit null from the API (no department opinion) as Inherit', async () => {
    stub(null as unknown as undefined);
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    const select = await screen.findByRole('combobox', { name: /note generation trigger/i });
    expect(select.textContent).toContain('Inherit from tenant');
  });

  it('0 axe violations on the note generation trigger field', async () => {
    stub(undefined);
    const { container } = renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    await screen.findByRole('combobox', { name: /note generation trigger/i });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows Inherit when summaryTrigger is absent, lists the three options and explains Manual', async () => {
    stub(undefined);
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    const select = await screen.findByRole('combobox', { name: /note generation trigger/i });
    expect(select.textContent).toContain('Inherit from tenant');
    expect(screen.getByText(/only when the clinician presses Generate Summary/i)).toBeDefined();
    const labels = Array.from((await nativeSelect()).options).map((o) => [o.value, o.textContent]);
    expect(labels).toEqual([
      ['__inherit__', 'Inherit from tenant'],
      ['MANUAL', 'Manual (Generate Summary)'],
      ['AUTO_ON_STOP', 'Automatic on stop'],
    ]);
  });

  it('saves MANUAL with If-Match and the {summaryTrigger, expectedVersion} body', async () => {
    const calls = stub('AUTO_ON_STOP', () => Response.json({ id: 'dep-1', version: 4 }, { headers: { etag: '"4"' } }));
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    const select = await screen.findByRole('combobox', { name: /note generation trigger/i });
    expect(select.textContent).toContain('Automatic on stop');
    choose(await nativeSelect(), 'MANUAL');
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.url).toBe(PATH);
    expect(patch.headers.get('if-match')).toBe('"3"');
    expect(patch.body).toEqual({ summaryTrigger: 'MANUAL', expectedVersion: 3 });
  });

  it('sends null to clear back to inherit', async () => {
    const calls = stub('MANUAL', () => Response.json({ id: 'dep-1', version: 4 }, { headers: { etag: '"4"' } }));
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    choose(await nativeSelect(), '__inherit__');
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ summaryTrigger: null, expectedVersion: 3 });
  });

  it('on 412 tells the user it changed and reloads the department', async () => {
    const calls = stub('MANUAL', () => Response.json({ message: 'Version conflict', statusCode: 412 }, { status: 412 }));
    renderWithProviders(<DepartmentPromptConfigPanel departmentId="dep-1" onEdit={() => {}} />);
    choose(await nativeSelect(), 'AUTO_ON_STOP');
    const reload = await screen.findByRole('button', { name: /reload latest/i });
    const before = calls.filter((c) => c.method === 'GET' && c.url.endsWith('/departments/dep-1')).length;
    fireEvent.click(reload);
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url.endsWith('/departments/dep-1')).length).toBeGreaterThan(before));
  });
});
