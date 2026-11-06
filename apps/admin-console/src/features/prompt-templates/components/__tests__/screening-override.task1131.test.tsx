/**
 * TASK-1131 — the approve panel after a screening refusal.
 *
 *  - AC-1 / AC-2: the refusal shows the blocking reason, never an advisory, with the window counts.
 *  - AC-11: "Approve anyway" is offered to a super admin on a `medical_scope` refusal and to nobody else;
 *    the dialog takes a reason and the step-up password, and says the override is recorded.
 *  - AC-12: an overridden version is shown clearly on the template.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { GatewayError } from '@/shared/api';
import { ApprovalPin, ScreeningOverrideNotice, isOverridableRefusal, screeningOutcome } from '../approval-pin';
import { ApprovePanel } from '../governance-tab';
import type { PromptTemplate } from '../../api/types';

const mocks = vi.hoisted(() => ({
  session: { isElevated: true, effectiveIsElevated: true } as Record<string, unknown>,
  approveError: null as unknown,
  approveData: undefined as unknown,
  overrideError: null as unknown,
  approve: vi.fn(),
  override: vi.fn(),
  calls: 0,
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/api')>()),
  getJson: vi.fn(async () => ({ items: [] })),
}));
vi.mock('@/shared/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/auth')>()),
  useSession: () => ({ data: mocks.session }),
  usePermissions: () => ({ data: [] }),
}));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  // ApprovePanel calls this twice per render: the plain approve first, the override second.
  useApproveTemplate: () => {
    const isOverride = mocks.calls++ % 2 === 1;
    return {
      mutate: isOverride ? mocks.override : mocks.approve,
      isPending: false,
      error: isOverride ? mocks.overrideError : mocks.approveError,
      data: isOverride ? undefined : mocks.approveData,
      reset: vi.fn(),
    };
  },
}));

const template = { id: 'pt-1', name: 'Cardiology Notes', tenantId: 't-1', status: 'PUBLISHED', currentVersionNumber: 4, content: 'Summarise the visit.' } as unknown as PromptTemplate;

const medicalScope = { code: 'PROMPT_SCREENING_UNSAFE', reason: 'off medical scope', digest: 'd', check: 'medical_scope', regions: ['ab12'] };
const advisory = { code: 'PROMPT_INJECTION_ADVISORY', reason: 'injection classifier flagged the text', digest: 'd' };

const refusal = (findings: unknown[], code: string, extra: Record<string, unknown> = {}) =>
  new GatewayError(409, 'Prompt screening refused the template — approval blocked.', 'Conflict', { reason: 'PROMPT_SCREENING_REFUSED', code, findings, ...extra });

const medicalRefusal = () => refusal([advisory, medicalScope], 'PROMPT_SCREENING_UNSAFE', { windows: 8, offScopeWindows: 1 });

const approveAnyway = () => screen.queryByRole('button', { name: /approve anyway/i });

function openDialog() {
  renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
  fireEvent.click(approveAnyway()!);
  return screen.getByRole('alertdialog');
}

function fill(dialog: HTMLElement, reason: string, password: string) {
  fireEvent.change(within(dialog).getByLabelText(/reason for the override/i), { target: { value: reason } });
  fireEvent.change(within(dialog).getByLabelText(/your password/i), { target: { value: password } });
  fireEvent.click(within(dialog).getByRole('checkbox'));
}

const REASON = 'Reviewed by clinical lead; the judge misread a date rule.';

beforeEach(() => {
  mocks.session = { isElevated: true, effectiveIsElevated: true };
  mocks.approveData = undefined;
  mocks.approveError = null;
  mocks.overrideError = null;
  mocks.calls = 0;
  mocks.approve.mockReset();
  mocks.override.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
});
afterEach(cleanup);

describe('screeningOutcome / isOverridableRefusal', () => {
  it('reads the window counts of a refusal', () => {
    expect(screeningOutcome(medicalRefusal())).toMatchObject({ unavailable: false, windows: 8, offScopeWindows: 1 });
  });

  it('leaves them absent when the gateway did not say', () => {
    expect(screeningOutcome(refusal([medicalScope], 'PROMPT_SCREENING_UNSAFE'))).not.toHaveProperty('windows');
  });

  it('is null for any other error', () => {
    expect(screeningOutcome(new GatewayError(409, 'Eval gate failed', 'Conflict', { reason: 'EVAL_GATE_FAILED' }))).toBeNull();
    expect(screeningOutcome(new Error('boom'))).toBeNull();
  });

  it.each([
    ['medical scope with an advisory', [advisory, medicalScope], true],
    ['injection beside medical scope', [medicalScope, { code: 'PROMPT_SCREENING_INJECTION', digest: 'd' }], false],
    ['PII', [{ code: 'PROMPT_CONTAINS_PII', digest: 'd' }], false],
    ['an unsafe block from no named check', [{ code: 'PROMPT_SCREENING_UNSAFE', digest: 'd' }], false],
    ['advisories only', [advisory], false],
  ])('%s → %s', (_label, findings, expected) => {
    expect(isOverridableRefusal({ unavailable: false, findings: findings as never })).toBe(expected);
  });

  it('an unavailable screen is never overridable', () => {
    expect(isOverridableRefusal({ unavailable: true, findings: [medicalScope] })).toBe(false);
  });
});

describe('ApprovePanel — after a passing approve (AC-B1)', () => {
  it('shows the advisories as a quiet note, not an alert', () => {
    mocks.approveData = { ...template, screeningAdvisories: [{ code: 'PROMPT_INJECTION_ADVISORY', reason: 'r' }] };
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    const note = screen.getByRole('status');
    expect(note.textContent).toMatch(/Approved with a note/);
    expect(note.textContent).toMatch(/Possible instruction override/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows nothing when the approve raised no advisory', () => {
    mocks.approveData = { ...template };
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(screen.queryByText(/Approved with a note/)).toBeNull();
  });
});

describe('ApprovePanel — after a refusal', () => {
  it('shows the blocking reason and the window counts, with the advisory apart and not as the cause (AC-B2)', () => {
    mocks.approveError = medicalRefusal();
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/Unsafe content/);
    expect(alert.textContent).toMatch(/1 of 8 sections judged off medical scope/);
    const noted = within(alert).getByText(/not the reason for this refusal/i).parentElement as HTMLElement;
    expect(noted.textContent).toMatch(/Possible instruction override/);
    expect(noted.textContent).not.toMatch(/Unsafe content/);
  });

  it('shows no advisory section on a refusal that has none', () => {
    mocks.approveError = refusal([medicalScope], 'PROMPT_SCREENING_UNSAFE');
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(screen.queryByText(/not the reason for this refusal/i)).toBeNull();
  });

  it('omits the counts when they are unknown', () => {
    mocks.approveError = refusal([medicalScope], 'PROMPT_SCREENING_UNSAFE');
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(screen.getByRole('alert').textContent).not.toMatch(/judged off medical scope/);
  });

  it('a refusal is the panel, not a toast', () => {
    mocks.approve.mockImplementation((_input: unknown, options: { onError: (error: unknown) => void }) => options.onError(medicalRefusal()));
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    fireEvent.click(screen.getByRole('button', { name: /approve for clinical use/i }));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('a super admin is offered "Approve anyway" on a medical-scope refusal', () => {
    mocks.approveError = medicalRefusal();
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(approveAnyway()).not.toBeNull();
  });

  it.each([
    ['a tenant admin', { isElevated: false, effectiveIsElevated: false }],
    ['a super admin impersonating somebody else', { isElevated: true, effectiveIsElevated: false }],
  ])('%s is never offered it', (_label, session) => {
    mocks.session = session;
    mocks.approveError = medicalRefusal();
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(approveAnyway()).toBeNull();
  });

  it.each([
    ['injection', refusal([medicalScope, { code: 'PROMPT_SCREENING_INJECTION', digest: 'd' }], 'PROMPT_SCREENING_UNSAFE')],
    ['PII', refusal([{ code: 'PROMPT_CONTAINS_PII', digest: 'd' }], 'PROMPT_CONTAINS_PII')],
    ['an unavailable screen', new GatewayError(503, 'Prompt screening is unavailable.', 'Service Unavailable', { code: 'PROMPT_SCREENING_UNAVAILABLE', findings: [] })],
  ])('even a super admin is not offered it on %s', (_label, error) => {
    mocks.approveError = error;
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(approveAnyway()).toBeNull();
  });

  it('nobody is offered it before a refusal', () => {
    renderWithProviders(<ApprovePanel template={template} etag={'"5"'} />);
    expect(approveAnyway()).toBeNull();
  });
});

describe('ScreeningOverrideDialog', () => {
  beforeEach(() => {
    mocks.approveError = medicalRefusal();
  });

  it('says the override is recorded, and arms only on the acknowledgement', () => {
    const dialog = openDialog();
    expect(dialog.textContent).toMatch(/recorded/i);
    expect(dialog.textContent).toMatch(/audit log/i);
    const confirm = within(dialog).getByRole('button', { name: /approve anyway/i }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox'));
    expect(confirm.disabled).toBe(false);
  });

  it('labels both fields and asks for the password as a password', () => {
    const dialog = openDialog();
    expect(within(dialog).getByLabelText(/reason for the override/i)).toBeTruthy();
    const password = within(dialog).getByLabelText(/your password/i) as HTMLInputElement;
    expect(password.type).toBe('password');
    expect(password.autocomplete).toBe('current-password');
  });

  it('sends the trimmed reason and the password in the override body', () => {
    const dialog = openDialog();
    fill(dialog, `  ${REASON}  `, 'secret');
    fireEvent.click(within(dialog).getByRole('button', { name: /approve anyway/i }));
    expect(mocks.override).toHaveBeenCalledWith(
      { id: 'pt-1', reason: REASON, etag: '"5"', override: { reason: REASON, password: 'secret' } },
      expect.anything(),
    );
  });

  it('a short reason says so and sends nothing', () => {
    const dialog = openDialog();
    fill(dialog, 'too short', 'secret');
    fireEvent.click(within(dialog).getByRole('button', { name: /approve anyway/i }));
    expect(mocks.override).not.toHaveBeenCalled();
    expect((within(dialog).getByLabelText(/reason for the override/i) as HTMLElement).getAttribute('aria-invalid')).toBe('true');
  });

  it('an empty password says so and sends nothing', () => {
    const dialog = openDialog();
    fill(dialog, REASON, '');
    fireEvent.click(within(dialog).getByRole('button', { name: /approve anyway/i }));
    expect(mocks.override).not.toHaveBeenCalled();
    expect(dialog.textContent).toMatch(/Enter your password/);
  });

  it('shows a refused step-up inside the dialog and stays open', () => {
    mocks.overrideError = new GatewayError(401, 'Step-up re-authentication failed: incorrect password.');
    const dialog = openDialog();
    expect(within(dialog).getByRole('alert').textContent).toMatch(/incorrect password/);
  });

  it('on success, closes and confirms', async () => {
    mocks.override.mockImplementation((_input: unknown, options: { onSuccess: () => void }) => options.onSuccess());
    const dialog = openDialog();
    fill(dialog, REASON, 'secret');
    fireEvent.click(within(dialog).getByRole('button', { name: /approve anyway/i }));
    expect(mocks.toastSuccess).toHaveBeenCalledWith(expect.stringMatching(/recorded override/));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('clears the password when it closes', async () => {
    const dialog = openDialog();
    fill(dialog, REASON, 'secret');
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(approveAnyway()!);
    expect((within(screen.getByRole('alertdialog')).getByLabelText(/your password/i) as HTMLInputElement).value).toBe('');
  });
});

describe('an overridden version on the template', () => {
  const screeningOverride = {
    overriddenBy: 'admin-1',
    overriddenAt: '2026-11-05T10:00:00.000Z',
    reason: REASON,
    versionNumber: 3,
    bodyDigests: ['d'],
    findings: [{ code: 'PROMPT_SCREENING_UNSAFE', check: 'medical_scope', digest: 'd' }],
    windows: 8,
    offScopeWindows: 1,
  };
  const pinned = { approvedVersionNumber: 3, currentVersionNumber: 3, status: 'APPROVED' } as const;

  it('ApprovalPin marks it in text, not by colour alone', () => {
    render(<ApprovalPin template={{ ...pinned, screeningOverride }} />);
    expect(screen.getByText(/screening overridden/i)).toBeTruthy();
  });

  it('ApprovalPin shows no mark on an ordinary approval', () => {
    render(<ApprovalPin template={pinned} />);
    expect(screen.queryByText(/screening overridden/i)).toBeNull();
  });

  it('the notice says who, when, why and how much was off scope', () => {
    render(<ScreeningOverrideNotice template={{ screeningOverride }} />);
    const notice = screen.getByRole('region', { name: /screening override/i });
    expect(notice.textContent).toMatch(/v3/);
    expect(notice.textContent).toContain(REASON);
    expect(notice.textContent).toContain('admin-1');
    expect(notice.textContent).toMatch(/1 of 8 sections/);
  });

  it('the notice renders nothing without an override', () => {
    const { container } = render(<ScreeningOverrideNotice template={{}} />);
    expect(container.textContent).toBe('');
  });
});
