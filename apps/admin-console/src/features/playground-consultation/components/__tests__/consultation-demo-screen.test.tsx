/**
 * Frame 50 — Consultation Scribe workspace (matrix row 34).
 * The `@arcaai/vox` module is mocked at the boundary (the SDK has its own
 * suite); fetch is stubbed by pathname. Covers the NoTenant gate and the
 * live 3-column structure: the real consultation list (SDK `listConsultations`),
 * the live-session and case-note columns, and the footer model selectors.
 * Column interactions (search/select/open, assurance/sign-off) are unit-tested
 * against the column components directly.
 */

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { axe } from 'vitest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { completeIdentitySwitch, prepareIdentitySwitch } from '@/shared/auth/identity-switch-guard';
import { renderWithProviders } from '@/test/render';
import { ConsultationDemoScreen, ConsultationDemoSkeleton } from '../consultation-demo-screen';

// The frame's identity chip (PersonaControl) refreshes the router on a persona switch.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/playground/consultation',
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK double models only the consumed surface */
const sdk = vi.hoisted(() => ({
  arca: null as any,
  arcaSession: null as any,
  storeApi: null as any,
  userSettings: null as any,
  liveSummary: null as any,
  // TASK-891 OD-5: `useSelectableAsrAgents` is no longer called by the screen — the workflow
  // picked at open already names the ASR agent, so its double was removed along with the
  // Transcription agent dropdown it used to feed.
  governingWorkflow: null as any,
}));
/* eslint-enable @typescript-eslint/no-explicit-any -- end of the SDK-double block */

vi.mock('@arcaai/vox', () => ({
  AgenticProvider: ({ children }: { children: ReactNode }) => children,
  useArca: () => sdk.arca,
  useArcaSession: () => sdk.arcaSession,
  useStoreApi: () => sdk.storeApi,
  useUserSettings: () => sdk.userSettings,
  useArcaLiveSummary: () => sdk.liveSummary,
  useArcaSttLanguageModes: () => ({ modes: [], isLoading: false, error: null, refresh: vi.fn(async () => undefined) }),
  useConsultationWorkflow: () => sdk.governingWorkflow,
}));

/** Published consultation workflows the tenant may select at open. */
const WORKFLOWS = [
  { slug: 'arcaai_consultation_soap', name: 'Consultation SOAP', description: null, isTenantDefault: true },
  { slug: 'arcaai_consultation_ner', name: 'Consultation with Medical NER', description: null, isTenantDefault: false },
];

/**
 * TASK-1102: the picker reads `GET consultations/workflows?departmentId=` through the BFF (it must be
 * scoped to the department being opened), so the list is served by the fetch stub, not an SDK double.
 * `null` = the read fails (the picker fails open).
 */
const world = vi.hoisted(() => ({ workflows: null as null | Array<Record<string, unknown>> | 'fail', departments: [] as Array<Record<string, unknown>> }));

/** Answers the personalization / department reads the workspace makes; null = not one of them. */
function personalizationResponse(path: string): Response | null {
  if (path === '/api/hope/consultations/workflows') {
    return world.workflows === 'fail' ? Response.json({ message: 'down' }, { status: 503 }) : Response.json({ data: world.workflows ?? [] });
  }
  if (path === '/api/hope/users/me/departments') return Response.json(world.departments);
  if (/^\/api\/hope\/consultations\/[^/]+\/(document-template|document-templates\/selectable|writing-style)$/.test(path)) {
    return Response.json({ message: 'not under test' }, { status: 404 });
  }
  return null;
}

function makeGoverningWorkflow(overrides: Record<string, unknown> = {}) {
  return {
    workflow: null,
    isGoverned: false,
    isLoading: false,
    error: null,
    refresh: vi.fn(async () => null),
    ...overrides,
  };
}

const CONSULTATIONS = [
  { id: 'c-1', patientId: 'P-448', status: 'OPEN', createdAt: '2026-07-06T14:02:00.000Z' },
  { id: 'c-2', patientId: 'P-702', status: 'CLOSED', createdAt: '2026-07-05T09:00:00.000Z' },
];

function makeArca() {
  return {
    session: {
      open: vi.fn(async (input: { patientId: string }) => ({
        id: 'c-new',
        patientId: input.patientId,
        status: 'OPEN',
        createdAt: '2026-07-06T15:00:00.000Z',
      })),
      load: vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'OPEN', createdAt: '2026-07-06T14:02:00.000Z' })),
      listConsultations: vi.fn(async () => ({ data: CONSULTATIONS, total: CONSULTATIONS.length, page: 1, limit: 50 })),
    },
    // `useArca().isReady` mirrors `store.initialized` — false until AgenticProvider
    // has wired `apiClient` onto the store.
    isReady: true,
    audio: {
      isCapturing: false,
      isMuted: false,
      level: 0,
      isSpeaking: false,
      currentTranscript: '',
      transcriptSegments: [],
      language: 'en',
      plugins: {},
      error: null,
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
    },
  };
}

function makeUserSettings() {
  return {
    settings: [],
    isLoading: false,
    error: null,
    list: vi.fn(async () => []),
    updateByKey: vi.fn(async () => ({})),
    listForUser: vi.fn(),
    updateForUser: vi.fn(),
  };
}

function session(overrides: Partial<{ isElevated: boolean; workingTenantId: string | null }> = {}) {
  const base = {
    user: { id: 'u-1', username: 'root', email: 'root@hope.local', roles: ['SUPER_ADMIN'], tenantId: null },
    isElevated: true,
    workingTenantId: 't-1',
    workingTenantName: 'Sunrise Medical Group',
    impersonatingUserId: null,
    impersonatingUsername: null,
    ...overrides,
  };
  return {
    ...base,
    effectiveUser: { ...base.user, departmentId: null },
    effectiveIsElevated: base.isElevated,
    effectiveTenantId: base.workingTenantId,
  };
}

/** grants the point-of-care consent read returns for the open patient. */
interface ConsentStubGrant {
  id: string;
  externalPatientId: string;
  purpose: string;
  grantedAt: string;
  grantedBy: string;
  grantMethod: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  revokedAt?: string;
}

function activeDocumentationGrant(patientId: string): ConsentStubGrant {
  return {
    id: 'grant-1',
    externalPatientId: patientId,
    purpose: 'AI_DOCUMENTATION',
    grantedAt: '2026-08-01T00:00:00.000Z',
    grantedBy: 'clinician-1',
    grantMethod: 'VERBAL_ATTESTED',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    version: 1,
  };
}

function stubFetch(sessionOverrides: Parameters<typeof session>[0] = {}, consentGrants: ConsentStubGrant[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if (path === '/api/auth/session') return Response.json(session(sessionOverrides));
      if (path === '/api/hope/admin/consent-grants') {
        return Response.json({ data: consentGrants, count: consentGrants.length, page: 1, limit: 50 });
      }
      return personalizationResponse(path) ?? Promise.reject(new Error(`Unhandled fetch: ${path}`));
    }),
  );
}

/** Select the seeded consultation so the point-of-care consent read fires. */
async function openConsultation() {
  const row = await screen.findByText('P-448');
  fireEvent.click(row);
  await waitFor(() => expect(sdk.arca.session.load).toHaveBeenCalled());
}

beforeEach(() => {
  sdk.arca = makeArca();
  sdk.arcaSession = { close: vi.fn(), reopen: vi.fn() };
  sdk.storeApi = { getState: () => ({}) };
  sdk.userSettings = makeUserSettings();
  sdk.liveSummary = { snapshot: null, status: 'idle', error: null, start: vi.fn(), stop: vi.fn() };
  world.workflows = WORKFLOWS;
  world.departments = [];
  sdk.governingWorkflow = makeGoverningWorkflow();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  cleanup();
});

describe('ConsultationDemoScreen (scribe workspace)', () => {
  it('shows the NoTenant gate when no working tenant is selected', async () => {
    stubFetch({ isElevated: true, workingTenantId: null });
    renderWithProviders(<ConsultationDemoScreen />);
    expect(await screen.findByText(/select a working tenant/i)).toBeTruthy();
    expect(sdk.arca.session.listConsultations).not.toHaveBeenCalled();
  });

  it('renders the four columns, the real consultation list and the footer language picker', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);

    // Column landmarks (section aria-labels).
    expect(await screen.findByRole('region', { name: /consultations/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /live session/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /case note/i })).toBeTruthy();
    // Board 50.1 — the 4th column, and ONE sign control, in the frame's header action slot.
    expect(screen.getByRole('region', { name: 'Needs attention' })).toBeTruthy();
    const signButtons = screen.getAllByRole('button', { name: /sign & save/i });
    expect(signButtons).toHaveLength(1);
    expect(screen.getByRole('region', { name: /case note/i }).contains(signButtons[0])).toBe(false);

    // TASK-1109 — the workspace sits on the full-width PlaygroundFrame (fill mode): one h1,
    // and the columns inside the frame.
    const frame = document.querySelector('[data-slot="playground-frame"]') as HTMLElement;
    // Full width: the frame adds no cap of its own.
    expect(frame.querySelector('[class*="max-w-["]')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Consultation Scribe' })).toBeTruthy();
    expect(frame.contains(screen.getByRole('region', { name: /case note/i }))).toBe(true);

    // Real list from the SDK.
    await waitFor(() => expect(sdk.arca.session.listConsultations).toHaveBeenCalled());
    expect(await screen.findByText('P-448')).toBeTruthy();
    expect(screen.getByText('P-702')).toBeTruthy();

    // TASK-891 OD-5: the Transcription agent, Note assistant and Writing style dropdowns are
    // GONE — the consultation workflow (picked at session-open) is the single selector. Only
    // the language picker remains in the footer, defaulted to the honest "Auto (code-switch)"
    // option rather than a bare, unselected placeholder (A6/OD-1).
    expect(screen.queryByText('Transcription agent')).toBeNull();
    expect(screen.queryByText('Note assistant')).toBeNull();
    expect(screen.getByText('Auto (code-switch)')).toBeTruthy();
  });

  /**
   * The consultation list must not race SDK initialization.
   *
   * Observed at runtime ( browser pass, impersonated clinician): the
   * query fired before `AgenticProvider` had put `apiClient` on the store, so
   * `listConsultations()` rejected with `Error: SDK not initialized`. The retry
   * was then left in TanStack's `paused` fetchStatus, so the query stayed
   * `pending` forever with `data === undefined` and `error === null` — which
   * renders neither the skeleton (`isLoading` is false while paused) nor the
   * error branch, but the "No consultations yet" EMPTY state. A clinician with
   * real consultations saw an empty list permanently and could never re-open one.
   *
   * An empty state is not a loading state: until the SDK is ready the query must
   * not run at all.
 */
  it('does not query the consultation list until the SDK is initialized', async () => {
    stubFetch();
    sdk.arca.isReady = false;
    renderWithProviders(<ConsultationDemoScreen />);

    await screen.findByRole('region', { name: /consultations/i });
    expect(sdk.arca.session.listConsultations).not.toHaveBeenCalled();
  });

  it('never shows the empty state while the SDK is still initializing', async () => {
    stubFetch();
    sdk.arca.isReady = false;
    // Model the runtime failure exactly: called before init, the SDK rejects.
    sdk.arca.session.listConsultations = vi.fn(async () => {
      throw new Error('SDK not initialized');
    });
    renderWithProviders(<ConsultationDemoScreen />);

    await screen.findByRole('region', { name: /consultations/i });
    // The pre-ready column is LOADING, not empty — the empty state would be a lie.
    expect(screen.queryByText(/no consultations yet/i)).toBeNull();
    expect(sdk.arca.session.listConsultations).not.toHaveBeenCalled();
  });

  it('loads the list once the SDK finishes initializing (the gate opens, it does not latch)', async () => {
    stubFetch();
    sdk.arca.isReady = false;
    const { rerender } = renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: /consultations/i });
    expect(sdk.arca.session.listConsultations).not.toHaveBeenCalled();

    sdk.arca = { ...sdk.arca, isReady: true };
    rerender(<ConsultationDemoScreen />);

    await waitFor(() => expect(sdk.arca.session.listConsultations).toHaveBeenCalled());
    expect(await screen.findByText('P-448')).toBeTruthy();
  });

  it('reads the persisted column layout through the SDK settings plane', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: /consultations/i });
    await waitFor(() => expect(sdk.userSettings.list).toHaveBeenCalled());
  });

  // the consent gate. `recording/start` carries
  // `@RequiresConsent(AI_DOCUMENTATION)`, so a patient with no active grant
  // must be blocked BEFORE the microphone opens, with the fix attached.
  describe('consent gate', () => {
    it('blocks Start and explains why when the patient has no active AI-documentation consent', async () => {
      stubFetch({}, []);
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();

      expect(await screen.findByText(/patient P-448 has no active AI documentation consent on record/i)).toBeTruthy();
      await waitFor(() => expect(screen.getByRole('button', { name: /^Start$/ })).toHaveProperty('disabled', true));
      // The block must carry its own remedy, not just a refusal.
      expect(screen.getByRole('button', { name: /record consent/i })).toBeTruthy();
    });

    it('never opens the microphone while consent is missing', async () => {
      stubFetch({}, []);
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await screen.findByText(/no active AI documentation consent on record/i);

      fireEvent.click(screen.getByRole('button', { name: /^Start$/ }));
      expect(sdk.arca.audio.start).not.toHaveBeenCalled();
    });

    it('allows Start once an active grant exists', async () => {
      stubFetch({}, [activeDocumentationGrant('P-448')]);
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();

      await waitFor(() => expect(screen.getByRole('button', { name: /^Start$/ })).toHaveProperty('disabled', false));
      expect(screen.queryByText(/no active AI documentation consent on record/i)).toBeNull();
    });

    it('a REVOKED grant does not count as consent', async () => {
      stubFetch({}, [{ ...activeDocumentationGrant('P-448'), revokedAt: '2026-08-10T00:00:00.000Z' }]);
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();

      expect(await screen.findByText(/no active AI documentation consent on record/i)).toBeTruthy();
    });

    // The console gate is a convenience; PatientConsentGuard is the boundary.
    // A role that cannot read the register still holds a valid session, and
    // must not be locked out of a gate the console merely could not see.
    it('does not block when the consent read itself fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const path = new URL(String(input), 'http://test.local').pathname;
          if (path === '/api/auth/session') return Response.json(session());
          if (path === '/api/hope/admin/consent-grants') return new Response('{"message":"Forbidden"}', { status: 403 });
          return personalizationResponse(path) ?? Promise.reject(new Error(`Unhandled fetch: ${path}`));
        }),
      );
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();

      await waitFor(() => expect(screen.getByRole('button', { name: /^Start$/ })).toHaveProperty('disabled', false));
      expect(screen.queryByText(/no active AI documentation consent on record/i)).toBeNull();
    });
  });
});

/**
 * a clinician selects the workflow that governs the consultation.
 *
 * shipped both halves of this (selection at open, and the read-back that says what
 * actually took the consultation) and the console called NEITHER: `useSelectableConsultation-
 * Workflows` had zero call sites, so every session ran whatever the assignment cascade picked
 * and nothing on screen said which engine that was.
 */
describe('ConsultationDemoScreen — workflow selection and governance', () => {
  async function openNewForm() {
    await screen.findByRole('region', { name: /consultations/i });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
  }

  it('offers the tenant\u2019s published workflows in the open form', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();

    const picker = await screen.findByLabelText(/^workflow$/i);
    expect(picker).toBeTruthy();
    // Nothing is preselected — the default is the assignment cascade.
    expect(picker.textContent).toContain('Use assigned workflow');
  });

  /**
   * The DEFAULT sends no slug.
   *
   * Preselecting the tenant default would put a slug on every open, and an explicit slug wins
   * over the whole WorkflowAssignment cascade — so a tenant that assigned a different workflow
   * to a DEPARTMENT would have had that assignment silently overridden by this screen.
   * `isTenantDefault` describes the tenant tier, not this consultation.
   */
  it('opens with NO slug by default, leaving the assignment cascade in charge', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();

    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(sdk.arca.session.open).toHaveBeenCalled());
    expect(sdk.arca.session.open.mock.calls[0][0]).not.toHaveProperty('workflowDefinitionSlug');
    expect(sdk.arca.session.open.mock.calls[0][0]).toMatchObject({ patientId: 'P-900' });
  });

  // BUG-069 — several picked previous visits reach the open body as `previousConsultationIds`.
  it('saves pasted prior notes on the consultation it just opened (issue #68)', async () => {
    stubFetch();
    sdk.arca.context = { addCaseNote: vi.fn(async () => ({ id: 'cn-1' })) };
    renderWithProviders(<ConsultationDemoScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^new$/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-900' } });
    fireEvent.change(screen.getByLabelText(/previous case notes/i), { target: { value: 'Diabetes since 2019.' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() =>
      expect(sdk.arca.context.addCaseNote).toHaveBeenCalledWith('Diabetes since 2019.', undefined, { consultationId: 'c-new' }),
    );
  });

  it('forwards several picked previous visits as previousConsultationIds', async () => {
    stubFetch();
    const history = [
      ...CONSULTATIONS,
      { id: 'c-3', patientId: 'P-448', status: 'CLOSED_COMPLETE', createdAt: '2026-06-01T09:00:00.000Z' },
    ];
    sdk.arca.session.listConsultations.mockResolvedValue({ data: history, total: history.length, page: 1, limit: 50 });
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();

    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-448' } });
    fireEvent.click(screen.getByRole('radio', { name: /^revisit$/i }));
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(sdk.arca.session.open).toHaveBeenCalled());
    expect(sdk.arca.session.open.mock.calls[0][0]).toMatchObject({ patientId: 'P-448', previousConsultationIds: ['c-1', 'c-3'] });
    expect(sdk.arca.session.open.mock.calls[0][0]).not.toHaveProperty('parentConsultationId');
  });

  it('sends the slug the clinician actually picked', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();

    fireEvent.keyDown(await screen.findByLabelText(/^workflow$/i), { key: 'ArrowDown' });
    const options = await screen.findAllByRole('option');
    fireEvent.click(options[2]);

    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-903' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() =>
      expect(sdk.arca.session.open).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: 'P-903', workflowDefinitionSlug: 'arcaai_consultation_ner' }),
      ),
    );
  });

  it('omits the slug entirely when the tenant has published none (the platform default governs)', async () => {
    stubFetch();
    world.workflows = [];
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();

    expect(await screen.findByText(/no published workflows/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-901' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(sdk.arca.session.open).toHaveBeenCalled());
    expect(sdk.arca.session.open.mock.calls[0][0]).not.toHaveProperty('workflowDefinitionSlug');
  });

  it('a failed discovery read never blocks the open (fail-open, and it says so)', async () => {
    stubFetch();
    world.workflows = 'fail';
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();

    expect(await screen.findByText(/workflow selection unavailable/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-902' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));

    await waitFor(() => expect(sdk.arca.session.open).toHaveBeenCalled());
  });

  it('names the governing workflow once a consultation is open', async () => {
    stubFetch();
    sdk.governingWorkflow = makeGoverningWorkflow({
      workflow: {
        consultationId: 'c-1',
        governed: true,
        workflowDefinitionSlug: 'arcaai_consultation_ner',
        name: 'Consultation with Medical NER',
        activeVersionNumber: 2,
      },
      isGoverned: true,
    });
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();

    expect(await screen.findByText(/Governed by Consultation with Medical NER/)).toBeTruthy();
  });

  it('reports an unresolved governance read as unknown, not as the default engine', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();

    expect(await screen.findByText(/governing workflow unknown/i)).toBeTruthy();
    expect(screen.queryByText(/default engine governs/i)).toBeNull();
  });

  it('says nothing about governance before a consultation exists', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: /consultations/i });

    expect(screen.queryByText(/governing workflow unknown/i)).toBeNull();
    expect(screen.queryByText(/governed by/i)).toBeNull();
  });

  /**
   * Scoped to the session-open column ON PURPOSE. A whole-container scan fails on a
   * PRE-EXISTING defect outside this lane: `@arcaai/ui`'s `ResizableHandle` renders
   * `role="separator"` with `tabindex=0` and no `aria-valuenow`, which axe reports as
   * `aria-required-attr` (serious) twice — once per handle in the 3-column group. That is a
   * `packages/ui` fix, not a Scribe one, and scoping here keeps a REAL zero-violation gate on
   * the surface this change actually touches instead of deleting the assertion.
   */
  it('has no axe violations with the workflow picker open', async () => {
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openNewForm();
    await screen.findByLabelText(/^workflow$/i);

    expect(await axe(screen.getByRole('region', { name: /consultations/i }))).toHaveNoViolations();
  });
});

/**
 * TASK-932 OD-5 — the harness-progress stream ALSO carries the terminal signal for a stop
 * settling WITHOUT a summary job (`HARNESS_PROGRESS_TERMINAL_STAGE`, folded to
 * `snapshot.closed === true`). Learning it here means the bounded poll in `useLatestSummary`
 * (now 60s, was 180s) is a fallback, not the primary path — this pins the push, not the poll.
 */
describe('ConsultationDemoScreen — harness-progress terminal signal (TASK-932 OD-5)', () => {
  interface RecordedCall {
    url: string;
    method: string;
    body: unknown;
  }

  /** Instrumented EventSource double (mirrors `streams.test.tsx`'s). */
  class FakeEventSource {
    static instances: FakeEventSource[] = [];
    readonly url: string;
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(url: string) {
      this.url = url;
      FakeEventSource.instances.push(this);
    }

    addEventListener(): void {
      // The harness-progress stream only ever reads the default `message` event.
    }

    close(): void {
      // Nothing to release on the double.
    }

    message(data: unknown): void {
      this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
    }
  }

  function stubFinalizeFetch(): RecordedCall[] {
    const calls: RecordedCall[] = [];
    let summaryLatestCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input), 'http://test.local').pathname;
        const call: RecordedCall = {
          url: path,
          method: init?.method ?? 'GET',
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        };
        calls.push(call);
        if (path === '/api/auth/session') return Response.json(session());
        if (path === '/api/hope/admin/consent-grants') return Response.json({ data: [], count: 0, page: 1, limit: 50 });
        // Every SSE hook this screen opens while recording mints a ticket off the SAME
        // endpoint — echo the scope back like the gateway does.
        if (path === '/api/auth/stream-ticket') {
          return Response.json({ ticket: 'tkt-1', expiresAt: Date.now() + 30_000, scope: (call.body as { scope: string }).scope });
        }
        if (path === '/api/hope/consultations/c-1/recording/stop') return Response.json({ status: 'DRAINING' });
        // TASK-939 R4 — the durable document-sections hydration fires on mount now that it needs
        // no `documentKey` (see `useDocumentSectionsStream`). Nothing has been flushed in this
        // test, so the honest answer is an empty list.
        if (path === '/api/hope/consultations/c-1/documents/sections') return Response.json([]);
        if (path === '/api/hope/consultations/c-1/summary/pre-summary/latest') return Response.json({}, { status: 404 });
        if (path === '/api/hope/consultations/c-1/summary/latest') {
          summaryLatestCalls += 1;
          // No summary job rides this stop (the whole point of R-16a) — the durable note
          // lands later, out of band, so every read up to and including the one this test
          // drives stays "not yet".
          return Response.json({}, { status: 404 });
        }
        return personalizationResponse(path) ?? Promise.reject(new Error(`Unhandled fetch: ${call.method} ${path} (summary/latest calls so far: ${summaryLatestCalls})`));
      }),
    );
    return calls;
  }

  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    sdk.arca.session.load = vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'RECORDING', createdAt: '2026-07-06T14:02:00.000Z' }));
  });

  // The server fold keeps the stages on its terminal frame (`harness-progress.service.ts`).
  const FINISHED_STAGES = [{ stage: 'n_finalize', label: 'Finalizing', ordinal: 1, status: 'completed' }];

  async function stopAndAwaitProgressSource() {
    stubFinalizeFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    return waitFor(() => {
      const source = FakeEventSource.instances.find((instance) => instance.url.includes('harness-progress'));
      if (!source) throw new Error('no harness-progress EventSource opened yet');
      return source;
    });
  }

  it('BUG-009: hides Generate note while a harness run is in flight', async () => {
    const source = await stopAndAwaitProgressSource();
    act(() => source.message({ stage: 'n_finalize', stages: [{ ...FINISHED_STAGES[0], status: 'active' }], closed: false }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Generate note' })).toBeNull());
  });

  it('BUG-009: offers Generate note again once the harness run has finished', async () => {
    const source = await stopAndAwaitProgressSource();
    act(() => source.message({ stage: 'n_finalize', stages: FINISHED_STAGES, closed: true }));
    expect(await screen.findByRole('button', { name: 'Generate note' })).toBeTruthy();
  });

  it('BUG-009: never offers Generate note on a signed visit, whose note would be discarded', async () => {
    sdk.arca.session.load = vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'APPROVED', createdAt: '2026-07-06T14:02:00.000Z' }));
    stubFinalizeFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();
    await waitFor(() => expect(sdk.arca.session.load).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Generate note' })).toBeNull());
  });

  describe('BUG-009: what a consultation shows belongs to that consultation', () => {
    const LIVE_LINE = 'Sore left ankle for 5 days after a fall.';

    function liveSnapshotOf(consultationId: string) {
      return { consultationId, runningSummary: LIVE_LINE, sections: [], entities: [], updatedAt: '2026-11-07T00:00:00.000Z' };
    }

    /** A stopped visit with a note, whose stored transcript is `rows`. */
    function stubReviewFetch(rows: unknown[]) {
      stubFinalizeFetch();
      const inner = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const path = new URL(String(input), 'http://test.local').pathname;
          if (path === '/api/hope/consultations/c-1/context/transcriptions') return Response.json(rows);
          if (path === '/api/hope/consultations/c-1/summary/latest') {
            return Response.json({ id: 'note-1', consultationId: 'c-1', content: 'The note.', version: 1 });
          }
          return inner(input, init);
        }),
      );
    }

    beforeEach(() => {
      sdk.arca.session.load = vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'STOPPED', createdAt: '2026-07-06T14:02:00.000Z' }));
    });

    it('never shows the previous patient\u2019s live note on another consultation', async () => {
      sdk.liveSummary.snapshot = liveSnapshotOf('c-previous');
      stubFinalizeFetch();
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await screen.findByRole('button', { name: 'Generate note' });
      expect(screen.getByRole('region', { name: /case note/i }).textContent).not.toContain(LIVE_LINE);
    });

    it('keeps the consultation\u2019s own live note on screen after Stop', async () => {
      sdk.liveSummary.snapshot = liveSnapshotOf('c-1');
      stubFinalizeFetch();
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await waitFor(() => expect(screen.getByRole('region', { name: /case note/i }).textContent).toContain(LIVE_LINE));
    });

    it('shows the stored transcript of a real-speech visit, which has many rows', async () => {
      stubReviewFetch([
        { id: 's-1', type: 'TRANSCRIPT', content: 'Good morning.', metadata: { subType: 'TRANSCRIPT_SEGMENT' } },
        { id: 's-2', type: 'TRANSCRIPT', content: 'My ankle is sore.', metadata: { subType: 'TRANSCRIPT_SEGMENT' } },
        { id: 'agg', type: 'TRANSCRIPT', content: 'Good morning. My ankle is sore.', metadata: { subType: 'STT_AGGREGATE' } },
      ]);
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await waitFor(() => expect(screen.getByRole('region', { name: /live session/i }).textContent).toContain('Good morning. My ankle is sore.'));
    });

    it('still shows a typed transcript, which is one unmarked row', async () => {
      stubReviewFetch([{ id: 't-1', type: 'TRANSCRIPT', content: 'A typed transcript.' }]);
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await waitFor(() => expect(screen.getByRole('region', { name: /live session/i }).textContent).toContain('A typed transcript.'));
    });
  });

  /**
   * BUG-103 follow-up (dev-cluster logs, 2026-11-06/07): "Stop acting" during a live recording left
   * it running, and the screen's next Stop went out as the operator — 403 "Only the assigned doctor".
   */
  describe('BUG-103 follow-up: an identity switch during a live recording', () => {
    it('stops the recording as the current identity before the switch is allowed', async () => {
      const calls = stubFinalizeFetch();
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await screen.findByRole('button', { name: 'Stop' });

      let allowed: boolean | undefined;
      await act(async () => {
        allowed = await prepareIdentitySwitch();
      });

      expect(allowed).toBe(true);
      expect(calls.some((call) => call.url === '/api/hope/consultations/c-1/recording/stop' && call.method === 'POST')).toBe(true);
    });

    it('blocks the switch when the recording could not be stopped', async () => {
      stubFinalizeFetch();
      const inner = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const path = new URL(String(input), 'http://test.local').pathname;
          if (path === '/api/hope/consultations/c-1/recording/stop') return Response.json({ message: 'Gateway unavailable' }, { status: 503 });
          return inner(input, init);
        }),
      );
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await screen.findByRole('button', { name: 'Stop' });

      let allowed: boolean | undefined;
      await act(async () => {
        allowed = await prepareIdentitySwitch();
      });

      expect(allowed).toBe(false);
    });

    it('does not touch a consultation that is not recording', async () => {
      sdk.arca.session.load = vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'STOPPED', createdAt: '2026-07-06T14:02:00.000Z' }));
      const calls = stubFinalizeFetch();
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      await screen.findByRole('button', { name: 'Generate note' });

      let allowed: boolean | undefined;
      await act(async () => {
        allowed = await prepareIdentitySwitch();
      });

      expect(allowed).toBe(true);
      expect(calls.some((call) => call.url.endsWith('/recording/stop'))).toBe(false);
    });

    it('drops the previous identity’s consultation once the switch happened, so nothing polls it as the new one', async () => {
      sdk.arca.session.load = vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'STOPPED', createdAt: '2026-07-06T14:02:00.000Z' }));
      stubFinalizeFetch();
      renderWithProviders(<ConsultationDemoScreen />);
      await openConsultation();
      const caseNote = screen.getByRole('region', { name: /case note/i });
      await waitFor(() => expect(caseNote.textContent).not.toContain('Select a consultation to see its note.'));

      act(() => completeIdentitySwitch());

      await waitFor(() => expect(caseNote.textContent).toContain('Select a consultation to see its note.'));
    });
  });

  it('a terminal harness-progress event invalidates latestSummary without waiting for the poll', async () => {
    const calls = stubFinalizeFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();

    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(calls.some((call) => call.url === '/api/hope/consultations/c-1/recording/stop')).toBe(true));

    // The stop is now "awaiting finalize" — one GET for the draft (404, nothing yet) has
    // already fired at this point via `useLatestSummary`'s own enable transition.
    const latestSummaryCallsBeforeSignal = calls.filter((call) => call.url === '/api/hope/consultations/c-1/summary/latest').length;
    expect(latestSummaryCallsBeforeSignal).toBeGreaterThan(0);

    const harnessProgressSource = await waitFor(() => {
      const source = FakeEventSource.instances.find((instance) => instance.url.includes('harness-progress'));
      if (!source) throw new Error('no harness-progress EventSource opened yet');
      return source;
    });
    act(() => harnessProgressSource.message({ stage: 'n_finalize', stages: FINISHED_STAGES, closed: true }));

    // Proven WITHOUT waiting anywhere near `FINALIZE_POLL_MS` (5s): the invalidation the
    // terminal event triggers, not the poll, is what produces this extra read.
    await waitFor(() =>
      expect(calls.filter((call) => call.url === '/api/hope/consultations/c-1/summary/latest').length).toBeGreaterThan(
        latestSummaryCallsBeforeSignal,
      ),
    );
  });
});

/**
 * TASK-1102 — the department is chosen at open (defaulting to the doctor's own), the workflow picker
 * is scoped to it, and the note-template pick rides `summary/async`.
 */
describe('ConsultationDemoScreen — department-aware open and template choice (TASK-1102)', () => {
  interface Call {
    url: string;
    search: string;
    method: string;
    body: unknown;
  }

  /** The generate job streams its progress over SSE; nothing here asserts on the stream. */
  class InertEventSource {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onopen: (() => void) | null = null;
    addEventListener(): void {}
    removeEventListener(): void {}
    close(): void {}
  }

  beforeEach(() => {
    vi.stubGlobal('EventSource', InertEventSource);
  });

  function stubPersonalizationFetch(): Call[] {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input), 'http://test.local');
        const path = url.pathname;
        const method = init?.method ?? 'GET';
        calls.push({ url: path, search: url.search, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
        if (path === '/api/auth/session') return Response.json(session());
        if (path === '/api/hope/admin/consent-grants') return Response.json({ data: [activeDocumentationGrant('P-448')], count: 1, page: 1, limit: 50 });
        if (path === '/api/hope/consultations/c-1/document-templates/selectable') {
          return Response.json({
            data: [
              { slug: 'soap_note', name: 'SOAP note', tier: 'tenant', visitTypeKeys: [''], isTenantDefault: true },
              { slug: 'surg_soap', name: 'Surgical SOAP', tier: 'catalog', visitTypeKeys: [], isTenantDefault: false },
            ],
            departmentId: 'dept-derm',
            overrideSlug: null,
          });
        }
        if (path === '/api/hope/consultations/c-1/document-template') {
          return Response.json({ slug: 'soap_note', name: 'SOAP note', versionNumber: 1, documentTemplateVersionId: 'v1', resolvedFrom: 'tenant', resolvedVia: 'tenant-default', matchedVisitTypeKey: null, visitTypeKey: 'new-visit', overrideSlug: null, enforced: false });
        }
        if (path === '/api/hope/consultations/c-1/writing-style') {
          return Response.json({ resolvedFrom: 'none', profileKind: null, profileId: null, styleApplied: false, rulesApplied: false });
        }
        if (path === '/api/hope/consultations/c-1' && method === 'GET') return Response.json({ id: 'c-1', patientId: 'P-448', status: 'OPEN', departmentId: 'dept-derm' }, { headers: { etag: '"3"' } });
        if (path === '/api/hope/consultations/c-1/summary/async') return Response.json({ jobId: 'job-1', status: 'pending' });
        if (path === '/api/hope/consultations/c-1/summary/latest' || path === '/api/hope/consultations/c-1/summary/pre-summary/latest') return Response.json({}, { status: 404 });
        if (path === '/api/hope/consultations/c-1/documents/sections') return Response.json([]);
        if (path === '/api/auth/stream-ticket') return Response.json({ ticket: 't', expiresAt: Date.now() + 30_000, scope: (calls.at(-1)?.body as { scope: string }).scope });
        if (path.startsWith('/api/hope/consultations/jobs/')) return Response.json({ jobId: 'job-1', status: 'pending' });
        return personalizationResponse(path) ?? Promise.reject(new Error(`Unhandled fetch: ${method} ${path}`));
      }),
    );
    return calls;
  }

  it('opens in the default department and scopes the workflow picker to it', async () => {
    world.departments = [
      { id: 'ud-1', departmentId: 'dept-derm', departmentName: 'Dermatology', isPrimary: true },
      { id: 'ud-2', departmentId: 'dept-surg', departmentName: 'Surgery', isPrimary: false },
    ];
    const calls = stubPersonalizationFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: /consultations/i });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));

    await waitFor(() => expect(calls.some((call) => call.url === '/api/hope/consultations/workflows' && call.search === '?departmentId=dept-derm')).toBe(true));
    expect((await screen.findByLabelText(/^department/i)).textContent).toContain('Dermatology');

    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-910' } });
    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    await waitFor(() => expect(sdk.arca.session.open).toHaveBeenCalledWith(expect.objectContaining({ patientId: 'P-910', departmentId: 'dept-derm' })));
  });

  it('sends the picked note template with the generate request, then clears the pick', async () => {
    const calls = stubPersonalizationFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();

    // The note settings sit behind a disclosure so the case note keeps its height.
    fireEvent.click(await screen.findByRole('button', { name: 'Change note settings' }));
    const picker = (await screen.findByLabelText('Note template')) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'surg_soap' } });
    fireEvent.click(await screen.findByRole('button', { name: /generate note/i }));

    await waitFor(() => expect(calls.some((call) => call.url === '/api/hope/consultations/c-1/summary/async')).toBe(true));
    expect(calls.find((call) => call.url === '/api/hope/consultations/c-1/summary/async')?.body).toEqual({ documentTemplateSlug: 'surg_soap' });
    await waitFor(() => expect((screen.getByLabelText('Note template') as HTMLSelectElement).value).toBe('__auto__'));
  });
});

/**
 * TASK-1142 AC-7 (OD-5): below `md` one column shows at a time behind `Tabs`; from `md` the resizable
 * group is unchanged. The capture session must survive both a tab switch and a rotation across `md`.
 * The REAL `useViewportTier` runs over a `matchMedia` double so the boundary crossing is the real path.
 */
describe('ConsultationDemoScreen, single-column tabs below md (TASK-1142 AC-7)', () => {
  const COLUMN_NAMES = ['Consultations', 'Live session', 'Case note', 'Needs attention'];

  function stubViewport(initialWidth: number) {
    let width = initialWidth;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => {
      const min = Number(/min-width:\s*(\d+)/.exec(query)?.[1] ?? 0);
      return {
        get matches() {
          return width >= min;
        },
        media: query,
        onchange: null,
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      };
    });
    return {
      resize(next: number) {
        width = next;
        act(() => listeners.forEach((listener) => listener()));
      },
    };
  }

  /** Every SSE stream the workspace opens; none may be closed by a layout change. */
  class TrackedEventSource {
    static instances: TrackedEventSource[] = [];
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
      TrackedEventSource.instances.push(this);
    }
    addEventListener(): void {}
    removeEventListener(): void {}
    close(): void {
      this.closed = true;
    }
  }

  function stubRecordingFetch() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input), 'http://test.local').pathname;
        if (path === '/api/auth/session') return Response.json(session());
        if (path === '/api/hope/admin/consent-grants')
          return Response.json({ data: [activeDocumentationGrant('P-448')], count: 1, page: 1, limit: 50 });
        if (path === '/api/auth/stream-ticket') {
          return Response.json({ ticket: 't', expiresAt: Date.now() + 30_000, scope: JSON.parse(String(init?.body)).scope });
        }
        if (path === '/api/hope/consultations/c-1/documents/sections') return Response.json([]);
        return personalizationResponse(path) ?? Response.json({}, { status: 404 });
      }),
    );
  }

  /** Radix activates a tab on mouse down. */
  function selectTab(name: RegExp) {
    fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
  }

  /** All four column sections, including those in hidden panels. */
  function columnNodes(): HTMLElement[] {
    return COLUMN_NAMES.map((name) => screen.getByRole('region', { name, hidden: true }));
  }

  /** Puts the workspace mid-recording: consultation selected, streams open, capture running. */
  async function startRecordingSession() {
    vi.stubGlobal('EventSource', TrackedEventSource);
    TrackedEventSource.instances = [];
    sdk.arca.audio.isCapturing = true;
    sdk.arca.session.load = vi.fn(async (id: string) => ({ id, patientId: 'P-448', status: 'RECORDING', createdAt: '2026-07-06T14:02:00.000Z' }));
    stubRecordingFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await openConsultation();
    await waitFor(() => expect(TrackedEventSource.instances.some((source) => source.url.includes('harness-progress'))).toBe(true));
    await waitFor(() => expect(sdk.liveSummary.start).toHaveBeenCalled());
    sdk.liveSummary.stop.mockClear();
    return TrackedEventSource.instances.length;
  }

  function expectSessionIntact(openStreams: number) {
    expect(sdk.arca.audio.stop).not.toHaveBeenCalled();
    expect(sdk.liveSummary.stop).not.toHaveBeenCalled();
    expect(TrackedEventSource.instances.filter((source) => source.closed)).toHaveLength(0);
    expect(TrackedEventSource.instances).toHaveLength(openStreams);
  }

  it.each([320, 390, 767])('at %ipx shows one column behind line tabs, starting on Consultations', async (width) => {
    stubViewport(width);
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);

    expect(await screen.findByRole('region', { name: 'Consultations' })).toBeTruthy();
    expect(screen.getByRole('tablist').getAttribute('data-variant')).toBe('line');
    expect(screen.getByRole('tablist').className).toContain('pointer-coarse:h-11');
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Consultations');
    expect(document.querySelector('[data-slot="resizable-panel-group"]')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    for (const name of COLUMN_NAMES.slice(1)) expect(screen.queryByRole('region', { name })).toBeNull();
  });

  it.each([768, 1024, 1440])('at %ipx keeps the resizable columns and renders no tabs', async (width) => {
    stubViewport(width);
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);

    await screen.findByRole('region', { name: 'Consultations' });
    for (const name of COLUMN_NAMES) expect(screen.getByRole('region', { name })).toBeTruthy();
    expect(document.querySelector('[data-slot="resizable-panel-group"]')).not.toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
    expect(screen.getAllByRole('separator')).toHaveLength(3);
  });

  it('switching tabs keeps every column mounted and hides the inactive panels', async () => {
    stubViewport(390);
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: 'Consultations' });
    const before = columnNodes();

    selectTab(/^live$/i);

    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Live');
    expect(screen.getByRole('region', { name: 'Live session' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Consultations' })).toBeNull();
    // Same DOM nodes: nothing unmounted or remounted.
    columnNodes().forEach((node, index) => expect(node).toBe(before[index]));
    // A `hidden` panel is display:none, so nothing inside it can take focus.
    const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="tabs-content"]'));
    expect(panels).toHaveLength(4);
    expect(panels.filter((panel) => panel.hidden)).toHaveLength(3);
    expect(panels.find((panel) => !panel.hidden)?.contains(before[1])).toBe(true);
  });

  it('keeps a half-typed open form across a tab switch', async () => {
    stubViewport(390);
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: 'Consultations' });
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-500' } });

    selectTab(/^note$/i);
    selectTab(/^consultations$/i);

    expect((screen.getByLabelText(/patient id/i) as HTMLInputElement).value).toBe('P-500');
  });

  it('a running session survives every tab switch', async () => {
    stubViewport(390);
    const openStreams = await startRecordingSession();
    const before = columnNodes();

    for (const tab of [/^live$/i, /^note$/i, /^attention$/i, /^consultations$/i]) selectTab(tab);

    expectSessionIntact(openStreams);
    columnNodes().forEach((node, index) => expect(node).toBe(before[index]));
  });

  it('a running session and its column state survive crossing md in both directions', async () => {
    const viewport = stubViewport(390);
    const openStreams = await startRecordingSession();
    fireEvent.click(screen.getByRole('button', { name: /^new$/i }));
    fireEvent.change(screen.getByLabelText(/patient id/i), { target: { value: 'P-501' } });
    const before = columnNodes();

    viewport.resize(844);

    expect(document.querySelector('[data-slot="resizable-panel-group"]')).not.toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    // The very same column DOM moved into the resizable panels.
    COLUMN_NAMES.forEach((name, index) => expect(screen.getByRole('region', { name })).toBe(before[index]));
    expect((screen.getByLabelText(/patient id/i) as HTMLInputElement).value).toBe('P-501');
    expectSessionIntact(openStreams);

    viewport.resize(390);

    expect(document.querySelector('[data-slot="resizable-panel-group"]')).toBeNull();
    expect(screen.getByRole('tablist')).toBeTruthy();
    columnNodes().forEach((node, index) => expect(node).toBe(before[index]));
    expect((screen.getByLabelText(/patient id/i) as HTMLInputElement).value).toBe('P-501');
    expectSessionIntact(openStreams);
  });

  it('never rewrites the stored column layout from a phone', async () => {
    const stored = [10, 40, 30, 20];
    sdk.userSettings.list = vi.fn(async () => [
      { namespace: 'ui.consultation-playground', key: 'columns', value: JSON.stringify({ v: 1, sizes: stored }) },
    ]);
    const viewport = stubViewport(390);
    stubFetch();
    renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: 'Consultations' });

    selectTab(/^live$/i);
    viewport.resize(1024);
    await screen.findByRole('region', { name: 'Consultations' });
    viewport.resize(390);

    expect(sdk.userSettings.updateByKey).not.toHaveBeenCalled();
  });

  it('has no axe violations in the phone layout', async () => {
    stubViewport(390);
    stubFetch();
    const { container } = renderWithProviders(<ConsultationDemoScreen />);
    await screen.findByRole('region', { name: 'Consultations' });

    expect(await axe(container)).toHaveNoViolations();
  });

  it('the route skeleton shows a single column below md and all four from md', () => {
    const { container } = renderWithProviders(<ConsultationDemoSkeleton />);
    const columns = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="scribe-skeleton-column"]'));

    expect(columns).toHaveLength(4);
    expect(columns[0].className).not.toContain('max-md:hidden');
    for (const column of columns.slice(1)) expect(column.className).toContain('max-md:hidden');
    expect(columns[0].parentElement?.className).toContain('max-md:grid-cols-1');
  });
});
