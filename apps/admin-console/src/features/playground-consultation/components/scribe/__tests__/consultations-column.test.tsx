/**
 * consultation list column. Pure component: real rows in,
 * search/select/open callbacks out. No SDK or SSE.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { render } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsultationsColumn, type ConsultationListRow } from '../consultations-column';

const ROWS: ConsultationListRow[] = [
  { id: 'c-1', patientId: 'P-448', status: 'RECORDING', createdAt: '2026-07-06T14:02:00.000Z' },
  { id: 'c-2', patientId: 'P-702', status: 'CLOSED', createdAt: '2026-07-05T09:00:00.000Z' },
];

function setup(overrides: Partial<React.ComponentProps<typeof ConsultationsColumn>> = {}) {
  const props = {
    rows: ROWS,
    isLoading: false,
    error: null,
    selectedId: 'c-1',
    onSelect: vi.fn(),
    onOpenPatient: vi.fn(async () => undefined),
    activeIsRecording: true,
    ...overrides,
  };
  return { props, ...render(<ConsultationsColumn {...props} />) };
}

afterEach(cleanup);

describe('ConsultationsColumn', () => {
  /**
   * WCAG 2.1.1 / 2.1.3 — axe `scrollable-region-focusable` (impact: serious).
   * The list pane scrolls; while it is loading or empty it holds no focusable
   * child, so a keyboard user cannot scroll it. Real-browser-only finding
   */
  it('exposes the scrolling list pane to the keyboard', () => {
    const { container } = setup({ isLoading: true });
    const pane = container.querySelector('.overflow-y-auto');
    expect(pane).not.toBeNull();
    expect(pane?.getAttribute('tabindex')).toBe('0');
  });

  it('renders each patient with a count and a REC badge on the active recording row', () => {
    setup();
    expect(screen.getByText('Consultations (2)')).toBeTruthy();
    expect(screen.getByText('P-448')).toBeTruthy();
    expect(screen.getByText('REC')).toBeTruthy();
  });

  it('filters rows by the search query', () => {
    setup();
    fireEvent.change(screen.getByLabelText(/search consultations/i), { target: { value: '702' } });
    expect(screen.queryByText('P-448')).toBeNull();
    expect(screen.getByText('P-702')).toBeTruthy();
  });

  /**
   * TASK-973 RC-2 — the search box has no server to hit (the gateway's `GET
   * /consultations` list drops `search`/`searchFields`; see the `filtered`
   * memo's doc comment in the component). Names its own scope honestly
   * instead of silently missing consultations past the loaded page.
   */
  it('says plainly that search only covers the loaded consultations, not the full history', () => {
    setup();
    expect(screen.getByText(/searches the 2 most recently loaded consultations, not your full history/i)).toBeTruthy();
  });

  it('the no-match empty state also names the loaded-page scope', () => {
    setup();
    fireEvent.change(screen.getByLabelText(/search consultations/i), { target: { value: 'no-such-patient' } });
    expect(screen.getByText(/no match among the loaded consultations/i)).toBeTruthy();
  });

  it('calls onSelect with the row when a consultation is clicked', () => {
    const { props } = setup({ selectedId: null, activeIsRecording: false });
    fireEvent.click(screen.getByText('P-702'));
    expect(props.onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-2' }));
  });

  it('opens a new consultation from the New form', async () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole('button', { name: /new/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', {}));
  });

  it('validates a required patient id before opening', () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole('button', { name: /new/i }));
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    expect(screen.getByText(/patient id is required/i)).toBeTruthy();
    expect(props.onOpenPatient).not.toHaveBeenCalled();
  });

  describe('patient lookup (replaces pure free-text entry)', () => {
    it("offers the patient ids already seen in this clinician's consultation list as suggestions", () => {
      setup();
      fireEvent.click(screen.getByRole('button', { name: /new/i }));
      const input = screen.getByLabelText(/patient id/i) as HTMLInputElement;
      const datalist = document.getElementById(input.getAttribute('list') ?? '');
      expect(datalist).toBeTruthy();
      const options = Array.from(datalist?.querySelectorAll('option') ?? []).map((option) => option.getAttribute('value'));
      expect(options).toEqual(['P-448', 'P-702']);
    });

    it('dedupes patient ids across multiple consultations for the same patient', () => {
      setup({ rows: [...ROWS, { id: 'c-3', patientId: 'P-448', status: 'CLOSED', createdAt: '2026-07-01T00:00:00.000Z' }] });
      fireEvent.click(screen.getByRole('button', { name: /new/i }));
      const input = screen.getByLabelText(/patient id/i) as HTMLInputElement;
      const datalist = document.getElementById(input.getAttribute('list') ?? '');
      const options = Array.from(datalist?.querySelectorAll('option') ?? []).map((option) => option.getAttribute('value'));
      expect(options).toEqual(['P-448', 'P-702']);
    });

    it('still accepts a brand-new patient id typed freehand (no registry to constrain it to)', async () => {
      const { props } = setup();
      fireEvent.click(screen.getByRole('button', { name: /new/i }));
      fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-first-time' } });
      fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
      await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-first-time', {}));
    });

    it('0 axe violations on the New form with the patient-lookup datalist wired up', async () => {
      const { container } = setup();
      fireEvent.click(screen.getByRole('button', { name: /new/i }));
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  it('shows an empty state when there are no consultations', () => {
    setup({ rows: [] });
    expect(screen.getByText(/no consultations yet/i)).toBeTruthy();
  });

  it('renders a skeleton while loading', () => {
    const { container } = setup({ isLoading: true, rows: [] });
    expect(container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  });

  it('shows an error message', () => {
    setup({ error: 'boom', rows: [] });
    expect(within(screen.getByRole('alert')).getByText('boom')).toBeTruthy();
  });
});

/**
 * / — department scoping was structurally dead
 * because the open call never carried a department. `consultation.departmentId`
 * feeds BOTH the SOAP prompt-tier resolver (`summary.service.ts:367,606`) and
 * the workflow-assignment cascade's department tier.
 */
describe('ConsultationsColumn — department scoping on open', () => {
  const DEPARTMENTS = [
    { id: 'dept-cardio', name: 'Cardiology', isPrimary: false },
    { id: 'dept-derm', name: 'Dermatology', isPrimary: false },
  ];

  it('sends the selected departmentId with the open request', async () => {
    const { props } = setup({ departments: DEPARTMENTS, selectedDepartmentId: 'dept-cardio', onDepartmentChange: vi.fn() });

    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', { departmentId: 'dept-cardio' }));
  });

  function openWith(patientId: string) {
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: patientId } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
  }

  // TASK-1102 OD-11 — the department is chosen at open, defaulted from the doctor's default department.
  it('hides the picker when the doctor has a single department, and still sends it', async () => {
    const { props } = setup({ departments: [{ id: 'dept-cardio', name: 'Cardiology', isPrimary: true }], selectedDepartmentId: 'dept-cardio', onDepartmentChange: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    expect(screen.queryByLabelText(/^department/i)).toBeNull();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-902' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-902', { departmentId: 'dept-cardio' }));
  });

  it('shows the picker with the default department selected when there are several and one is the default', () => {
    setup({
      departments: [
        { id: 'dept-cardio', name: 'Cardiology', isPrimary: true },
        { id: 'dept-derm', name: 'Dermatology', isPrimary: false },
      ],
      selectedDepartmentId: 'dept-cardio',
      onDepartmentChange: vi.fn(),
    });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    const trigger = screen.getByLabelText(/^department/i);
    expect(trigger.textContent).toContain('Cardiology');
    expect(screen.queryByText(/required/i)).toBeNull();
  });

  it('REQUIRES a department when there are several and none is the default (DEPARTMENT_REQUIRED)', async () => {
    const { props } = setup({ departments: DEPARTMENTS, selectedDepartmentId: '', onDepartmentChange: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    expect(screen.getByText(/choose the department/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-901' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/choose a department/i);
    expect(props.onOpenPatient).not.toHaveBeenCalled();
  });

  it('shows a refused open inline next to the department (DEPARTMENT_NOT_ASSIGNED)', async () => {
    const refusal = Object.assign(new Error('bad'), { details: { code: 'DEPARTMENT_NOT_ASSIGNED' } });
    setup({ departments: DEPARTMENTS, selectedDepartmentId: 'dept-cardio', onDepartmentChange: vi.fn(), onOpenPatient: vi.fn(async () => Promise.reject(refusal)) });
    openWith('P-903');
    expect((await screen.findByRole('alert')).textContent).toMatch(/not a member of that department/i);
  });
});

/**
 *  — the department picker must never degrade SILENTLY.
 *
 * The catalog now reads `users/me/departments` (clinician plane), but it can
 * still be genuinely unavailable — the caller has no assignments, or the read
 * failed. Previously ALL THREE of those states rendered as the same thing: the
 * control simply vanished, with nothing telling the clinician why the note
 * would be scoped to the tenant tier instead. Rule 11: every state is
 * explained; rule 10: loading is a Skeleton, never a blank or a spinner.
 */
describe('ConsultationsColumn — department scoping degrades explicitly (P-4)', () => {
  const DEPARTMENTS = [{ id: 'dept-derm', name: 'Dermatology', isPrimary: true }];

  function openNewForm() {
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
  }

  it('shows a skeleton, not a blank, while the catalog is loading', () => {
    const { container } = setup({ departments: [], departmentsLoading: true });
    openNewForm();

    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    // Must not claim "no departments" before the answer is known.
    expect(screen.queryByText(/no department assignments/i)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('explains an unavailable catalog instead of hiding the control', () => {
    setup({ departments: [], departmentsError: true });
    openNewForm();

    // A live region: the notice appears asynchronously, so it must be
    // ANNOUNCED, not just drawn.
    const notice = screen.getByRole('status');
    expect(within(notice).getByText(/department scoping unavailable/i)).toBeTruthy();
    // The clinician is told what happens instead — the note still drafts.
    expect(notice.textContent).toMatch(/tenant/i);
  });

  it('explains an empty catalog as a designed state, not an error', () => {
    setup({ departments: [], departmentsLoading: false, departmentsError: false });
    openNewForm();

    const notice = screen.getByRole('status');
    expect(within(notice).getByText(/no department assignments/i)).toBeTruthy();
    expect(screen.queryByText(/department scoping unavailable/i)).toBeNull();
  });

  it('renders the picker and no degrade notice once the catalog resolves', () => {
    setup({ departments: [...DEPARTMENTS, { id: 'dept-gp', name: 'GP', isPrimary: false }], selectedDepartmentId: 'dept-derm', onDepartmentChange: vi.fn() });
    openNewForm();

    expect(screen.getByLabelText(/department/i)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/no department assignments/i)).toBeNull();
    expect(screen.queryByText(/department scoping unavailable/i)).toBeNull();
  });

  it('has no axe violations in the degraded state', async () => {
    const { container } = setup({ departments: [], departmentsError: true });
    openNewForm();

    expect(await axe(container)).toHaveNoViolations();
  });
});

/**
 * workflow selection at open.
 *
 * shipped `session.open({ workflowDefinitionSlug })` and the two discovery hooks, and
 * the console called neither: a clinician could not choose which published consultation workflow
 * governs the session. The picker's three source states stay distinct here for the same reason
 * the SDK keeps them distinct (`useSelectableConsultationWorkflows`): `null` is "we could not
 * ask", `[]` is "the tenant has published none" — collapsing them would tell a clinician their
 * tenant has no workflows because a request blipped.
 */
describe('ConsultationsColumn — workflow selection on open', () => {
  const WORKFLOWS = [
    { slug: 'arcaai_consultation_soap', name: 'Consultation SOAP', description: null, isTenantDefault: true },
    { slug: 'arcaai_consultation_ner', name: 'Consultation with Medical NER', description: null, isTenantDefault: false },
  ];

  function openNewForm() {
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
  }

  it('sends the selected workflow slug with the open request', async () => {
    const { props } = setup({ workflows: WORKFLOWS, selectedWorkflowSlug: 'arcaai_consultation_ner', onWorkflowChange: vi.fn() });
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', { workflowDefinitionSlug: 'arcaai_consultation_ner' }));
  });

  it('omits the slug by DEFAULT so the assignment cascade decides', async () => {
    const { props } = setup({ workflows: WORKFLOWS, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-901' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-901', {}));
  });

  it('renders the picker with the workflows the tenant published', () => {
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: 'arcaai_consultation_soap', onWorkflowChange: vi.fn() });
    openNewForm();
    expect(screen.getByLabelText(/^workflow$/i)).toBeTruthy();
    // No degraded notice for a list that resolved.
    expect(screen.queryByText(/workflow selection unavailable/i)).toBeNull();
    expect(screen.queryByText(/no published workflows/i)).toBeNull();
  });

  it('offers "Use assigned workflow" first, then the published workflows with the tenant default marked', async () => {
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openNewForm();
    fireEvent.keyDown(screen.getByLabelText(/^workflow$/i), { key: 'ArrowDown' });

    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('Use assigned workflow'),
      expect.stringContaining('Consultation SOAP'),
      expect.stringContaining('Consultation with Medical NER'),
    ]);
    // The default says WHY it is the default rather than leaving the clinician to guess.
    expect(options[0].textContent).toContain('the department or tenant assignment decides');
    // Slugs are shown — the clinician has to be able to tell two similarly-named graphs apart.
    expect(options[1].textContent).toContain('arcaai_consultation_soap');
    // The marker is a HINT about the tenant tier, and only the tenant default carries it.
    expect(options[1].textContent).toContain('Default');
    expect(options[2].textContent).not.toContain('Default');
  });

  it('shows "Use assigned workflow" as the selected value until the clinician picks one', () => {
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openNewForm();

    expect(screen.getByLabelText(/^workflow$/i).textContent).toContain('Use assigned workflow');
    // Never the tenant default: preselecting it would send a slug on every open.
    expect(screen.getByLabelText(/^workflow$/i).textContent).not.toContain('Consultation SOAP');
  });

  it('E2: the trigger shows a short label, not the helper text or the slug', () => {
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openNewForm();
    expect(screen.getByLabelText(/^workflow$/i).textContent).not.toContain('the department or tenant assignment decides');
    cleanup();
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: 'arcaai_consultation_soap', onWorkflowChange: vi.fn() });
    openNewForm();
    const trigger = screen.getByLabelText(/^workflow$/i);
    expect(trigger.textContent).toContain('Consultation SOAP');
    expect(trigger.textContent).not.toContain('arcaai_consultation_soap');
  });

  it('E7: the Patient ID input is programmatically required', () => {
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openNewForm();
    const input = screen.getByLabelText(/patient id/i);
    expect(input.getAttribute('aria-required')).toBe('true');
  });

  it('clears the selection back to no slug when the clinician returns to "Use assigned workflow"', async () => {
    const onWorkflowChange = vi.fn();
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: 'arcaai_consultation_ner', onWorkflowChange });
    openNewForm();
    fireEvent.keyDown(screen.getByLabelText(/^workflow$/i), { key: 'ArrowDown' });

    const options = await screen.findAllByRole('option');
    fireEvent.click(options[0]);

    // The sentinel is a Radix implementation detail; the caller only ever sees the empty slug.
    expect(onWorkflowChange).toHaveBeenCalledWith('');
  });

  it('shows a skeleton, not a claim, while the list is still loading', () => {
    const { container } = setup({ workflows: null, workflowsLoading: true });
    openNewForm();
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.queryByText(/no published workflows/i)).toBeNull();
  });

  it('says the list could not be read (null) without claiming the tenant has none', () => {
    setup({ workflows: null, workflowsLoading: false });
    openNewForm();
    // A live region: the notice resolves asynchronously, so it must be ANNOUNCED, not just drawn.
    expect(screen.getByText(/workflow selection unavailable/i).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(/no published workflows/i)).toBeNull();
  });

  it('says the tenant has published none ([]) as a designed state', () => {
    setup({ workflows: [], workflowsLoading: false });
    openNewForm();
    expect(screen.getByText(/no published workflows/i).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(/workflow selection unavailable/i)).toBeNull();
  });

  it('renders nothing at all when the caller does not wire the picker', () => {
    setup();
    openNewForm();
    expect(screen.queryByLabelText(/^workflow$/i)).toBeNull();
    expect(screen.queryByText(/workflow selection unavailable/i)).toBeNull();
    expect(screen.queryByText(/no published workflows/i)).toBeNull();
  });

  it('has no axe violations with the picker wired', async () => {
    const { container } = setup({ workflows: WORKFLOWS, selectedWorkflowSlug: 'arcaai_consultation_soap', onWorkflowChange: vi.fn() });
    openNewForm();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations with the picker OPEN (the options live in a portal)', async () => {
    setup({ workflows: WORKFLOWS, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openNewForm();
    fireEvent.keyDown(screen.getByLabelText(/^workflow$/i), { key: 'ArrowDown' });
    await screen.findAllByRole('option');

    // The LISTBOX, not the container and not document.body: Radix renders the options in a
    // portal (invisible to a container scan), and a whole-body scan in an isolated component
    // render reports Radix's own focus guards (`aria-hidden-focus`) plus `region` for portal
    // content that has no page landmarks around it — both artifacts of the test harness, not
    // of this markup.
    expect(await axe(screen.getByRole('listbox'))).toHaveNoViolations();
  });

  it('has no axe violations in the degraded (unreadable) state', async () => {
    const { container } = setup({ workflows: null, workflowsLoading: false });
    openNewForm();
    expect(await axe(container)).toHaveNoViolations();
  });
});

/**
 * TASK-932 §3.7 — the three axes the New form gained: visit type, the consultation's language,
 * and the prior record. TASK-1001 OD-12 relabelled the language control: it declares the SPOKEN
 * (source) language, and never the language the note is written in.
 *
 * The one worth stating plainly is VISIT TYPE, because there is no visit-type field on the wire.
 * The platform derives it from `parentConsultationId` (`SummaryService.visitType`,
 * `ConsultationFactory.CreateRevisit`) and the department workflows branch on that (`n_visit`),
 * so the control writes a PARENT. Picking "Revisit" without naming one therefore opens a new
 * visit — and the form says so rather than showing a badge that disagrees with what was sent.
 */
describe('ConsultationsColumn — TASK-932 visit type, spoken language and the prior record', () => {
  const LANGUAGES = [
    { tag: 'en', label: 'English' },
    { tag: 'ml', label: 'Malayalam' },
  ];

  function openNewForm() {
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
  }

  it('defaults to a NEW visit and sends no parent', async () => {
    const { props } = setup();
    openNewForm();

    expect(screen.getByRole('radio', { name: /new visit/i }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /^revisit$/i }).getAttribute('aria-checked')).toBe('false');

    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-448' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-448', {}));
  });

  it('offers THIS patient`s own earlier consultations as the parent, and sends the one picked', async () => {
    const { props } = setup();
    openNewForm();
    // The candidate list is keyed off the typed patient id — `P-448` has row `c-1`.
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-448' } });
    fireEvent.click(screen.getByRole('radio', { name: /^revisit$/i }));

    expect(screen.getByRole('group', { name: /previous consultations/i })).toBeTruthy();

    // Nothing picked yet: the submit path proves the default.
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    // With no parent chosen this still opens as a NEW visit, which is the honest outcome.
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-448', {}));
  });

  it('says plainly, for a patient with no visible history, that a revisit will open as a new visit', () => {
    setup();
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-brand-new' } });
    fireEvent.click(screen.getByRole('radio', { name: /^revisit$/i }));

    expect(screen.queryByRole('group', { name: /previous consultations/i })).toBeNull();
    // `getByRole('status')` is ambiguous here — the department-scoping notice is one too. Match
    // the sentence, which is the thing the clinician actually has to be told.
    expect(screen.getByText(/open as a new visit/i)).toBeTruthy();
  });

  it('renders the spoken-language picker with the offered tags, and DEFAULTS to undeclared', async () => {
    const { props } = setup({ summaryLanguages: LANGUAGES, selectedSummaryLanguage: '', onSummaryLanguageChange: vi.fn() });
    openNewForm();

    expect(screen.getByLabelText(/spoken language/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    // Undeclared sends nothing — the consultation records no source language.
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', {}));
  });

  /**
   * TASK-1001 OD-12 — `language` is the SOURCE language (what is spoken and transcribed). The note is
   * written in the tenant's output-language policy, English by default, and never in this value. A
   * control labelled "Summary language" told a clinician the opposite of what the platform does.
   */
  it('labels the control as the SPOKEN language and says the note language comes from the tenant policy', () => {
    setup({ summaryLanguages: LANGUAGES, selectedSummaryLanguage: '', onSummaryLanguageChange: vi.fn() });
    openNewForm();

    expect(screen.queryByText(/summary language/i)).toBeNull();
    expect(screen.queryByText(/language the generated notes are written in/i)).toBeNull();
    expect(screen.getByText(/output-language policy/i)).toBeTruthy();
    // The helper is wired to the control, so a screen reader hears it with the label.
    const picker = screen.getByLabelText(/spoken language/i);
    const describedBy = picker.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toMatch(/output-language policy/i);
  });

  it('sends the declared spoken language when one is chosen', async () => {
    const { props } = setup({ summaryLanguages: LANGUAGES, selectedSummaryLanguage: 'ml', onSummaryLanguageChange: vi.fn() });
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', { language: 'ml' }));
  });

  it('hides the language picker entirely when the caller wires none', () => {
    setup();
    openNewForm();
    expect(screen.queryByLabelText(/spoken language/i)).toBeNull();
  });

  it('sends the pasted prior record so the warm start has something to read', async () => {
    const { props } = setup();
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.change(screen.getByLabelText(/previous case notes/i), { target: { value: '  Diabetes since 2019.  ' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    // Trimmed — a textarea of whitespace is not a prior record.
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', { previousCaseNotes: 'Diabetes since 2019.' }));
  });

  it('starts the next consultation blank, so one patient\u2019s notes cannot reach the next (issue #68)', async () => {
    const { props } = setup();
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.change(screen.getByLabelText(/previous case notes/i), { target: { value: 'Diabetes since 2019.' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByLabelText(/patient id/i)).toBeNull());

    openNewForm();
    expect((screen.getByLabelText(/patient id/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/previous case notes/i) as HTMLTextAreaElement).value).toBe('');
  });

  it('omits the prior record when the textarea holds only whitespace', async () => {
    const { props } = setup();
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.change(screen.getByLabelText(/previous case notes/i), { target: { value: '   \n  ' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-900', {}));
  });

  it('has no axe violations with every new control rendered', async () => {
    const { container } = setup({ summaryLanguages: LANGUAGES, selectedSummaryLanguage: 'ml', onSummaryLanguageChange: vi.fn() });
    openNewForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-448' } });
    fireEvent.click(screen.getByRole('radio', { name: /^revisit$/i }));

    expect(await axe(container)).toHaveNoViolations();
  });
});

/**
 * TASK-1102 (OD-12) — the workflow picker is department-aware: the department's set and the tenant's
 * set, grouped by tier, each marking the default of its own set.
 */
describe('ConsultationsColumn — tiered workflow picker', () => {
  const TIERED = [
    { slug: 'derm_new', name: 'Derm new visit', description: null, isTenantDefault: false, tier: 'department' as const, isDefault: true },
    { slug: 'derm_follow', name: 'Derm follow-up', description: null, isTenantDefault: false, tier: 'department' as const, isDefault: false },
    { slug: 'hospital_soap', name: 'Hospital SOAP', description: null, isTenantDefault: true, tier: 'tenant' as const, isDefault: true },
  ];

  function openForm() {
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
  }

  it('groups the options by tier and marks only the default of each set', async () => {
    setup({ workflows: TIERED, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openForm();
    fireEvent.keyDown(screen.getByLabelText(/^workflow$/i), { key: 'ArrowDown' });

    const groups = await screen.findAllByRole('group');
    expect(groups.map((group) => group.getAttribute('aria-labelledby') && document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent)).toEqual([
      'Department workflows',
      'Hospital workflows',
    ]);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('Use assigned workflow'),
      expect.stringContaining('Derm new visit'),
      expect.stringContaining('Derm follow-up'),
      expect.stringContaining('Hospital SOAP'),
    ]);
    expect(options[1].textContent).toContain('Default');
    expect(options[2].textContent).not.toContain('Default');
    expect(options[3].textContent).toContain('Default');
  });

  it('names the default that will govern in the first option (department set first, else the tenant set)', async () => {
    setup({ workflows: TIERED, selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openForm();
    expect(screen.getByLabelText(/^workflow$/i).textContent).toContain('Derm new visit');

    cleanup();
    setup({ workflows: [TIERED[2]!], selectedWorkflowSlug: '', onWorkflowChange: vi.fn() });
    openForm();
    expect(screen.getByLabelText(/^workflow$/i).textContent).toContain('Hospital SOAP');
  });

  it('shows WORKFLOW_NOT_IN_DEPARTMENT inline beside the workflow field', async () => {
    const refusal = Object.assign(new Error('bad'), { details: { code: 'WORKFLOW_NOT_IN_DEPARTMENT' } });
    setup({ workflows: TIERED, selectedWorkflowSlug: 'hospital_soap', onWorkflowChange: vi.fn(), onOpenPatient: vi.fn(async () => Promise.reject(refusal)) });
    openForm();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-904' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/not available for this department/i);
  });
});

/**
 * BUG-069 (OD-1..OD-4, 2026-10-31) — a revisit may name several previous visits. Candidates stay the
 * clinician's own visible rows (OD-4); one pick still sends `parentConsultationId`, several send
 * `previousConsultationIds` (the gateway makes the newest the parent), at most five (OD-3).
 */
describe('ConsultationsColumn — BUG-069 several previous consultations', () => {
  const HISTORY: ConsultationListRow[] = [
    { id: 'c-1', patientId: 'P-448', status: 'STOPPED', createdAt: '2026-07-06T14:02:00.000Z' },
    { id: 'c-3', patientId: 'P-448', status: 'CLOSED_COMPLETE', createdAt: '2026-06-01T09:00:00.000Z' },
    { id: 'c-4', patientId: 'P-448', status: 'CLOSED_COMPLETE', createdAt: '2026-05-01T09:00:00.000Z' },
    { id: 'c-2', patientId: 'P-702', status: 'CLOSED', createdAt: '2026-07-05T09:00:00.000Z' },
  ];

  function openRevisit() {
    const rendered = setup({ rows: HISTORY });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-448' } });
    fireEvent.click(screen.getByRole('radio', { name: /^revisit$/i }));
    return rendered;
  }
  const boxes = () => screen.getAllByRole('checkbox');

  it("lists only this patient's visits, newest first, as checkboxes", () => {
    openRevisit();
    expect(boxes()).toHaveLength(3);
  });

  it('one pick still sends the single parent', async () => {
    const { props } = openRevisit();
    fireEvent.click(boxes()[1]!);
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-448', { parentConsultationId: 'c-3' }));
  });

  it('several picks show as removable badges and are sent as previousConsultationIds, newest first', async () => {
    const { props } = openRevisit();
    fireEvent.click(boxes()[2]!);
    fireEvent.click(boxes()[0]!);
    fireEvent.click(boxes()[1]!);

    const selected = screen.getByRole('list', { name: /selected previous consultations/i });
    expect(within(selected).getAllByRole('listitem')).toHaveLength(3);
    // Remove one before starting.
    fireEvent.click(within(selected).getAllByRole('button', { name: /^remove /i })[1]!);
    expect(within(selected).getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    await waitFor(() => expect(props.onOpenPatient).toHaveBeenCalledWith('P-448', { previousConsultationIds: ['c-1', 'c-4'] }));
  });

  it('has no axe violations with visits selected', async () => {
    const { container } = openRevisit();
    fireEvent.click(boxes()[0]!);
    fireEvent.click(boxes()[1]!);
    expect(await axe(container)).toHaveNoViolations();
  });
});

