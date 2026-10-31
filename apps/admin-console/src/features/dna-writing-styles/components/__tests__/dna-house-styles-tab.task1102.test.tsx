/**
 * TASK-1102 (AC-8, AC-13, OD-13) — the House styles tab: the ONE editor for the hospital (TENANT)
 * style and each department's style. Metadata-only list, content loaded only when the editor
 * opens, create / edit (If-Match) / activate / delete, and the OD-13 precedence explained.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { DnaHouseStyle } from '../../api/types';
import { HouseStylesTab } from '../house-styles-tab';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@arcaai/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Renders the real editor's error text from the `validate` it is given (default: strict JSON).
  CodeEditor: ({
    value,
    onChange,
    validate,
    ...rest
  }: {
    value: string;
    onChange: (v: string) => void;
    validate?: (v: string) => { ok: boolean };
    'aria-label'?: string;
  }) => {
    const ok = validate
      ? validate(value).ok
      : (() => {
          try {
            JSON.parse(value);
            return true;
          } catch {
            return false;
          }
        })();
    return (
      <>
        <textarea aria-label={rest['aria-label']} value={value} onChange={(event) => onChange(event.target.value)} />
        {ok ? null : <span>Invalid JSON</span>}
      </>
    );
  },
}));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

function style(overrides: Partial<DnaHouseStyle> = {}): DnaHouseStyle {
  return {
    id: 'hs-tenant',
    tenantId: 'tnt-1',
    scope: 'TENANT',
    departmentId: null,
    name: 'Hospital voice',
    isActive: true,
    hasStyleText: true,
    hasRedactionRules: false,
    version: 4,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
    createdBy: 'u-1',
    updatedBy: null,
    ...overrides,
  };
}

const HOSPITAL = style();
const SURGERY = style({
  id: 'hs-surgery',
  scope: 'DEPARTMENT',
  departmentId: 'dept-surgery',
  name: 'Surgery terse',
  version: 2,
  hasRedactionRules: true,
});
const DEPARTMENTS = [
  { id: 'dept-surgery', name: 'Surgery', code: 'SURG' },
  { id: 'dept-cardio', name: 'Cardiology', code: 'CARD' },
];

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function stubFetch(
  styles: DnaHouseStyle[] | 'error' = [HOSPITAL, SURGERY],
  custom: (call: Recorded) => Response | undefined = () => undefined,
): Recorded[] {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Recorded = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const handled = custom(call);
      if (handled) return handled;
      if (call.method === 'GET' && call.url === '/api/hope/admin/dna-writing-styles/house-styles') {
        return styles === 'error' ? Response.json({ message: 'boom' }, { status: 500 }) : Response.json(styles);
      }
      if (call.method === 'GET' && call.url.startsWith('/api/hope/admin/departments')) return Response.json(DEPARTMENTS);
      if (call.method === 'GET' && call.url === '/api/hope/admin/dna-writing-styles/house-styles/hs-surgery?include=content') {
        return Response.json({ ...SURGERY, styleText: 'Short sentences. No filler.', redactionRules: { rules: [] } }, { headers: { etag: '"2"' } });
      }
      throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('HouseStylesTab', () => {
  it('shows a skeleton while loading', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const { container } = renderWithProviders(<HouseStylesTab />);
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  it('lists the hospital style and each department with its style, metadata only', async () => {
    stubFetch();
    renderWithProviders(<HouseStylesTab />);
    expect(await screen.findByText('Hospital voice')).toBeDefined();
    expect(screen.getByText('Surgery terse')).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Hospital style' })).toBeDefined();
    expect(screen.getByRole('heading', { name: /Surgery/ })).toBeDefined();
    // A department without a style says so instead of leaving a blank row.
    expect(screen.getByText(/Cardiology/)).toBeDefined();
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
    // The list never reads content.
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('include=content'))).toBe(false);
  });

  it('explains the OD-13 precedence: doctor profile, then department, then hospital, and DNA must be on', async () => {
    stubFetch();
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Hospital voice');
    const note = screen.getByText(/doctor.s own profile wins/i);
    expect(note.textContent).toMatch(/department style/i);
    expect(note.textContent).toMatch(/hospital style/i);
    expect(note.textContent).toMatch(/switched on in the workflow/i);
  });

  it('shows an empty state when no house style exists yet', async () => {
    stubFetch([]);
    renderWithProviders(<HouseStylesTab />);
    expect(await screen.findByText('No house styles yet')).toBeDefined();
  });

  it('shows an error state with retry when the list fails', async () => {
    stubFetch('error');
    renderWithProviders(<HouseStylesTab />);
    expect(await screen.findByRole('button', { name: /retry/i })).toBeDefined();
  });

  it('creates a department style: POST with scope, department, name, text and parsed rules', async () => {
    const calls = stubFetch([HOSPITAL], (call) =>
      call.method === 'POST'
        ? Response.json(style({ id: 'hs-new', scope: 'DEPARTMENT', departmentId: 'dept-cardio', name: 'Cardio style' }), { status: 201 })
        : undefined,
    );
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Hospital voice');
    fireEvent.click(screen.getByRole('button', { name: 'New house style' }));
    const drawer = await screen.findByRole('dialog');
    // Owner: department scope + Cardiology.
    fireEvent.pointerDown(within(drawer).getByRole('combobox', { name: 'Owner' }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: /Cardiology/ }));
    fireEvent.change(within(drawer).getByLabelText(/^Name/), { target: { value: 'Cardio style' } });
    fireEvent.change(within(drawer).getByLabelText('Style text'), { target: { value: 'Plain language.' } });
    fireEvent.change(within(drawer).getByLabelText('Redaction rules'), {
      target: { value: '{"rules":[{"id":"r1","type":"remove","match":"literal","pattern":"Dr X"}]}' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.url).toBe('/api/hope/admin/dna-writing-styles/house-styles');
    expect(post?.headers.get('if-match')).toBeNull();
    expect(post?.body).toEqual({
      scope: 'DEPARTMENT',
      departmentId: 'dept-cardio',
      name: 'Cardio style',
      styleText: 'Plain language.',
      redactionRules: { rules: [{ id: 'r1', type: 'remove', match: 'literal', pattern: 'Dr X' }] },
    });
  });

  it('E6/E7: Save and Cancel live in the pinned footer, a disabled Save says why, and Name is required', async () => {
    stubFetch([HOSPITAL]);
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Hospital voice');
    fireEvent.click(screen.getByRole('button', { name: 'New house style' }));
    const drawer = await screen.findByRole('dialog');
    const footer = drawer.querySelector('[data-slot="sheet-footer"]') as HTMLElement;
    expect(within(footer).getByRole('button', { name: 'Save' })).toBeDefined();
    expect(within(footer).getByRole('button', { name: 'Cancel' })).toBeDefined();
    expect(within(footer).getByText(/enter a name/i)).toBeDefined();
    expect(within(drawer).getByLabelText(/^Name/).getAttribute('aria-required')).toBe('true');
  });

  it('the empty, optional redaction rules editor shows no JSON error', async () => {
    stubFetch([HOSPITAL]);
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Hospital voice');
    fireEvent.click(screen.getByRole('button', { name: 'New house style' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).queryByText(/Invalid JSON/i)).toBeNull();
  });

  it('blocks Save with a visible message when the redaction rules are not valid JSON', async () => {
    stubFetch([HOSPITAL]);
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Hospital voice');
    fireEvent.click(screen.getByRole('button', { name: 'New house style' }));
    const drawer = await screen.findByRole('dialog');
    fireEvent.change(within(drawer).getByLabelText(/^Name/), { target: { value: 'X' } });
    fireEvent.change(within(drawer).getByLabelText('Redaction rules'), { target: { value: '{ nope' } });
    expect(within(drawer).getByText(/not valid JSON/i)).toBeDefined();
    expect((within(drawer).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('loads content only when the editor opens, then PATCHes only changed fields with If-Match', async () => {
    const calls = stubFetch([HOSPITAL, SURGERY], (call) =>
      call.method === 'PATCH' ? Response.json({ ...SURGERY, name: 'Surgery tighter', version: 3 }, { headers: { etag: '"3"' } }) : undefined,
    );
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Surgery terse');
    expect(calls.some((call) => call.url.includes('include=content'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Surgery terse' }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect((within(drawer).getByLabelText('Style text') as HTMLTextAreaElement).value).toBe('Short sentences. No filler.'));
    expect(calls.some((call) => call.url.endsWith('hs-surgery?include=content'))).toBe(true);
    fireEvent.change(within(drawer).getByLabelText(/^Name/), { target: { value: 'Surgery tighter' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toBe('/api/hope/admin/dna-writing-styles/house-styles/hs-surgery');
    expect(patch?.headers.get('if-match')).toBe('"2"');
    expect(patch?.body).toEqual({ name: 'Surgery tighter', expectedVersion: 2 });
  });

  it('shows the reload strip on a 412 while editing', async () => {
    stubFetch([HOSPITAL, SURGERY], (call) =>
      call.method === 'PATCH' ? Response.json({ statusCode: 412, message: 'stale' }, { status: 412 }) : undefined,
    );
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Surgery terse');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Surgery terse' }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect((within(drawer).getByLabelText('Style text') as HTMLTextAreaElement).value).not.toBe(''));
    fireEvent.change(within(drawer).getByLabelText(/^Name/), { target: { value: 'Other' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    expect(await within(drawer).findByText(/changed by someone else/i)).toBeDefined();
  });

  it('activates an inactive style: POST :id/activate with If-Match', async () => {
    const inactive = style({ id: 'hs-b', scope: 'DEPARTMENT', departmentId: 'dept-surgery', name: 'Surgery alt', isActive: false, version: 7 });
    const calls = stubFetch([HOSPITAL, SURGERY, inactive], (call) =>
      call.method === 'POST' && call.url.endsWith('/hs-b/activate')
        ? Response.json({ ...inactive, isActive: true, version: 8 }, { headers: { etag: '"8"' } })
        : undefined,
    );
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Surgery alt');
    fireEvent.click(screen.getByRole('button', { name: 'Activate Surgery alt' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.headers.get('if-match')).toBe('"7"');
  });

  it('deletes after a confirmation: DELETE :id with If-Match', async () => {
    const calls = stubFetch([HOSPITAL, SURGERY], (call) => (call.method === 'DELETE' ? Response.json(SURGERY) : undefined));
    renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Surgery terse');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Surgery terse' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    const deleted = calls.find((call) => call.method === 'DELETE');
    expect(deleted?.url).toBe('/api/hope/admin/dna-writing-styles/house-styles/hs-surgery');
    expect(deleted?.headers.get('if-match')).toBe('"2"');
  });

  it('has zero axe violations once loaded', async () => {
    stubFetch();
    const { container } = renderWithProviders(<HouseStylesTab />);
    await screen.findByText('Hospital voice');
    expect(await axe(container)).toHaveNoViolations();
  });
});
