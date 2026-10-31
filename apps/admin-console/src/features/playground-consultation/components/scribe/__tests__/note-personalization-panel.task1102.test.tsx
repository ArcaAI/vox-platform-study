/**
 * TASK-1102 — the clinician's personalization controls on the note column: the department while the
 * consultation is OPEN (read-only afterwards), the document-template picker (grouped by tier, the
 * sticky choice, the default), and the provenance chips of the template and the writing style.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { ConsultationDocumentTemplate, ConsultationWritingStyle, SelectableTemplateList } from '../../../api/personalization';
import { NotePersonalizationPanel, type NotePersonalizationPanelProps } from '../note-personalization-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const RESOLVED: ConsultationDocumentTemplate = {
  slug: 'soap_note',
  name: 'SOAP note',
  versionNumber: 2,
  documentTemplateVersionId: 'v-1',
  resolvedFrom: 'department',
  resolvedVia: 'binding',
  matchedVisitTypeKey: 'new-visit',
  visitTypeKey: 'new-visit',
  overrideSlug: null,
  enforced: true,
};

const SELECTABLE: SelectableTemplateList = {
  data: [
    { slug: 'derm_soap', name: 'Derm SOAP', tier: 'department', visitTypeKeys: ['new-visit'], isTenantDefault: false },
    { slug: 'soap_note', name: 'SOAP note', tier: 'tenant', visitTypeKeys: [''], isTenantDefault: true },
    { slug: 'surg_soap', name: 'Surgical SOAP', tier: 'catalog', visitTypeKeys: [], isTenantDefault: false },
    { slug: 'builtin', name: 'Built-in note', tier: 'default', visitTypeKeys: [], isTenantDefault: false },
  ],
  departmentId: 'dept-1',
  overrideSlug: null,
};

const STYLE: ConsultationWritingStyle = { resolvedFrom: 'doctor', profileKind: 'doctor', profileId: 'p-1', styleApplied: true, rulesApplied: false };

interface World {
  resolved?: ConsultationDocumentTemplate;
  selectable?: SelectableTemplateList;
  style?: ConsultationWritingStyle;
  status?: string;
  departmentId?: string;
  patch?: () => Response;
  pending?: boolean;
}

function stubFetch(world: World = {}) {
  const calls: Array<{ url: string; method: string; ifMatch: string | null; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        ifMatch: new Headers(init?.headers).get('if-match'),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (world.pending) return new Promise<Response>(() => undefined);
      if (url.endsWith('/document-template')) return Response.json(world.resolved ?? RESOLVED);
      if (url.endsWith('/document-templates/selectable')) return Response.json(world.selectable ?? SELECTABLE);
      if (url.endsWith('/writing-style')) return Response.json(world.style ?? STYLE);
      if (url.endsWith('/consultations/c-1')) {
        if (method === 'PATCH') return (world.patch ?? (() => Response.json({ id: 'c-1', departmentId: 'dept-2' }, { headers: { etag: '"6"' } })))();
        return Response.json(
          { id: 'c-1', patientId: 'P', status: world.status ?? 'OPEN', departmentId: world.departmentId ?? 'dept-1' },
          { headers: { etag: '"5"' } },
        );
      }
      throw new Error(`Unexpected fetch in test: ${method} ${url}`);
    }),
  );
  return calls;
}

const DEPARTMENTS = [
  { id: 'dept-1', name: 'Dermatology', isPrimary: true },
  { id: 'dept-2', name: 'Surgery', isPrimary: false },
];

/** Most cases exercise the controls, so they open the disclosure first; `expand: false` keeps it collapsed. */
function renderPanel(overrides: Partial<NotePersonalizationPanelProps> = {}, { expand = true } = {}) {
  const props: NotePersonalizationPanelProps = {
    consultationId: 'c-1',
    status: 'OPEN',
    approved: false,
    departments: DEPARTMENTS,
    templateChoice: undefined,
    onTemplateChoiceChange: vi.fn(),
    choiceNotAllowed: false,
    ...overrides,
  };
  const view = renderWithProviders(<NotePersonalizationPanel {...props} />);
  const toggle = screen.queryByRole('button', { name: 'Change note settings' });
  if (expand && toggle) fireEvent.click(toggle);
  return { props, ...view };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('NotePersonalizationPanel — compact by default (the case note keeps its height)', () => {
  it('starts collapsed: the summary chips show, the department and template controls do not', async () => {
    stubFetch();
    renderPanel({}, { expand: false });
    await screen.findByTestId('provenance-template');
    expect(screen.getByTestId('provenance-style')).toBeDefined();
    const toggle = screen.getByRole('button', { name: 'Change note settings' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByLabelText('Note template')).toBeNull();
    expect(screen.queryByLabelText('Department')).toBeNull();
  });

  it('opens and closes the controls from the disclosure button', async () => {
    stubFetch();
    renderPanel({}, { expand: false });
    const toggle = screen.getByRole('button', { name: 'Change note settings' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const picker = await screen.findByLabelText('Note template');
    expect(picker.closest(`#${toggle.getAttribute('aria-controls')}`)).not.toBeNull();
    fireEvent.click(toggle);
    expect(screen.queryByLabelText('Note template')).toBeNull();
  });

  it('says in the summary that an unsent template pick is waiting', async () => {
    stubFetch();
    renderPanel({ templateChoice: 'surg_soap' }, { expand: false });
    expect((await screen.findByTestId('pending-template-choice')).textContent).toMatch(/applies when you generate/i);
  });
});

describe('NotePersonalizationPanel — template picker', () => {
  it('shows skeletons while the reads are in flight', () => {
    stubFetch({ pending: true });
    renderPanel();
    expect(screen.getByTestId('note-personalization-skeleton')).toBeDefined();
  });

  it('renders nothing without a consultation', () => {
    stubFetch();
    const { container } = renderPanel({ consultationId: null });
    expect(container.textContent).toBe('');
  });

  it('groups the templates by tier in order and marks the automatic resolution', async () => {
    stubFetch();
    renderPanel();
    const picker = (await screen.findByLabelText('Note template')) as HTMLSelectElement;
    const groups = Array.from(picker.querySelectorAll('optgroup')).map((group) => group.label);
    expect(groups).toEqual(['Department', 'Hospital', 'Other available', 'Built-in default']);
    expect(within(picker).getByRole('option', { name: /Automatic/ }).textContent).toContain('SOAP note');
    expect(picker.value).toBe('__auto__');
  });

  it('reports a chosen template, and "Use the default" as null', async () => {
    stubFetch();
    const view = renderPanel();
    const picker = await screen.findByLabelText('Note template');
    fireEvent.change(picker, { target: { value: 'surg_soap' } });
    expect(view.props.onTemplateChoiceChange).toHaveBeenCalledWith('surg_soap');
    fireEvent.change(picker, { target: { value: '__default__' } });
    expect(view.props.onTemplateChoiceChange).toHaveBeenLastCalledWith(null);
  });

  it('shows the sticky choice as selected, and an unsent pick over it', async () => {
    stubFetch({
      selectable: { ...SELECTABLE, overrideSlug: 'derm_soap' },
      resolved: { ...RESOLVED, slug: 'derm_soap', resolvedFrom: 'explicit', resolvedVia: 'choice', overrideSlug: 'derm_soap' },
    });
    renderPanel();
    expect(((await screen.findByLabelText('Note template')) as HTMLSelectElement).value).toBe('derm_soap');
    cleanup();
    stubFetch();
    renderPanel({ templateChoice: null });
    expect(((await screen.findByLabelText('Note template')) as HTMLSelectElement).value).toBe('__default__');
  });

  it('is disabled once approved, with the reason (CONSULTATION_APPROVED)', async () => {
    stubFetch();
    renderPanel({ approved: true });
    expect(((await screen.findByLabelText('Note template')) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText(/approved/i, { selector: '[data-slot="template-reason"]' })).toBeDefined();
  });

  it('is disabled with the reason when the caller is not the consultation doctor (TEMPLATE_CHOICE_NOT_ALLOWED)', async () => {
    stubFetch();
    renderPanel({ choiceNotAllowed: true });
    expect(((await screen.findByLabelText('Note template')) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText(/only the consultation.s doctor/i)).toBeDefined();
  });

  it('says so when the templates cannot be read, with a retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith('/selectable') ? Response.json({ message: 'x' }, { status: 500 }) : Response.json(RESOLVED),
      ),
    );
    renderPanel();
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not load the note templates/i);
    expect(screen.getByRole('button', { name: /retry/i })).toBeDefined();
  });
});

describe('NotePersonalizationPanel — provenance chips', () => {
  it('E5: announces chip changes politely', async () => {
    stubFetch();
    renderPanel();
    const template = await screen.findByTestId('provenance-template');
    expect(template.parentElement?.getAttribute('aria-live')).toBe('polite');
  });

  it('names the template tier and the way it was chosen, and the writing style profile', async () => {
    stubFetch();
    renderPanel();
    const template = await screen.findByTestId('provenance-template');
    expect(template.textContent).toMatch(/SOAP note/);
    expect(template.textContent).toMatch(/Department/);
    expect(template.textContent).toMatch(/binding/);
    const style = await screen.findByTestId('provenance-style');
    expect(style.textContent).toMatch(/Your style/i);
    expect(style.textContent).toMatch(/style applied/i);
    expect(style.textContent).not.toMatch(/rules applied/i);
  });

  it('says plainly when no writing style applies', async () => {
    stubFetch({ style: { resolvedFrom: 'none', profileKind: null, profileId: null, styleApplied: false, rulesApplied: false } });
    renderPanel();
    expect((await screen.findByTestId('provenance-style')).textContent).toMatch(/none/i);
  });
});

describe('NotePersonalizationPanel — department', () => {
  it('lets the doctor change the department while OPEN, sending If-Match', async () => {
    const calls = stubFetch();
    renderPanel();
    const select = (await screen.findByLabelText('Department')) as HTMLSelectElement;
    expect(select.value).toBe('dept-1');
    fireEvent.change(select, { target: { value: 'dept-2' } });
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')).toMatchObject({
      url: '/api/hope/consultations/c-1',
      ifMatch: '"5"',
      body: { departmentId: 'dept-2' },
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('is read-only after the consultation has left OPEN (DEPARTMENT_FIXED_AT_OPEN)', async () => {
    stubFetch({ status: 'RECORDING' });
    renderPanel({ status: 'RECORDING' });
    await screen.findByLabelText('Note template');
    expect(screen.queryByLabelText('Department')).toBeNull();
    expect(screen.getByText(/fixed once the consultation starts/i)).toBeDefined();
    expect(screen.getByText('Dermatology')).toBeDefined();
  });

  it('explains a refused change (DEPARTMENT_FIXED_AT_OPEN) and refetches', async () => {
    const calls = stubFetch({ patch: () => Response.json({ code: 'DEPARTMENT_FIXED_AT_OPEN', message: 'x' }, { status: 409 }) });
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Department'), { target: { value: 'dept-2' } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0]?.[0])).toMatch(/can no longer be changed/i);
    await waitFor(() => expect(calls.filter((call) => call.method === 'GET' && call.url.endsWith('/consultations/c-1')).length).toBeGreaterThan(1));
  });

  it('shows a single department as plain text', async () => {
    stubFetch();
    renderPanel({ departments: [DEPARTMENTS[0]!] });
    await screen.findByLabelText('Note template');
    expect(screen.queryByLabelText('Department')).toBeNull();
    expect(screen.getByText('Dermatology')).toBeDefined();
  });
});

describe('NotePersonalizationPanel — accessibility', () => {
  it('has no axe violations', async () => {
    stubFetch();
    const { container } = renderPanel();
    await screen.findByTestId('provenance-style');
    expect(await axe(container)).toHaveNoViolations();
  });
});
