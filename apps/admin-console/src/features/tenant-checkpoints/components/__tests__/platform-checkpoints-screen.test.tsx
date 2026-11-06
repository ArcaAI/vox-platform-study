import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { BulkRun, RecoverableArchive, TenantCheckpoint } from '../../api/types';
import { PlatformCheckpointsScreen } from '../platform-checkpoints-screen';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const RUN: BulkRun = {
  bulkRunId: 'run-1',
  status: 'COMPLETED_WITH_FAILURES',
  kind: 'MANUAL',
  includesMedia: true,
  startedAt: '2026-11-01T00:00:00.000Z',
  items: [
    { tenantId: 't-1', tenantName: 'Acme Clinic', checkpointId: 'cp-1', status: 'READY', failureReason: null, sizeBytes: '2048' },
    { tenantId: 't-2', tenantName: 'Busy Hospital', checkpointId: 'cp-2', status: 'CANCELLED', failureReason: 'TENANT_BUSY', sizeBytes: null },
    { tenantId: 't-3', tenantName: 'Broken Org', checkpointId: 'cp-3', status: 'FAILED', failureReason: 'EXPORT_FAILED', sizeBytes: null },
  ],
};

const ARCHIVE: RecoverableArchive = {
  objectKey: 'tenants/t-9/checkpoints/cp-9.hcp',
  sizeBytes: 4096,
  tenantId: 't-9',
  checkpointId: 'cp-9',
  readable: true,
  tenantKey: 'lost-clinic',
  createdAt: '2026-10-20T00:00:00.000Z',
  includesMedia: true,
  tenantExists: false,
  checkpointStatus: null,
  failureReason: null,
};

const VERIFIED: RecoverableArchive = { ...ARCHIVE, checkpointStatus: 'READY' };

const CHECKPOINT = { id: 'cp-9', tenantId: 't-9', label: 'Adopted', status: 'READY', kind: 'MANUAL', origin: 'UPLOADED' } as TenantCheckpoint;

interface Call {
  method: string;
  url: string;
  body: unknown;
}

interface Stub {
  runs?: BulkRun[];
  archives?: RecoverableArchive[];
  /** What the list returns once a recovery has run, as the real API drops a recovered archive. */
  archivesAfterRecovery?: RecoverableArchive[];
  startResponse?: () => Response;
  recoverResponse?: () => Response;
  hang?: boolean;
}

function stubFetch({ runs = [RUN], archives = [ARCHIVE], archivesAfterRecovery, startResponse, recoverResponse, hang = false }: Stub = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/auth/session')) return Response.json({});
      if (url.includes('/users/me/settings')) return Response.json([]);
      if (hang) return new Promise<Response>(() => undefined);
      calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.endsWith('/admin/tenant-checkpoints/runs') && method === 'POST') {
        return startResponse ? startResponse() : Response.json({ bulkRunId: 'run-2', queued: 2, skipped: 1, failed: 0 }, { status: 202 });
      }
      if (url.endsWith('/admin/tenant-checkpoints/runs')) return Response.json(runs);
      if (url.includes('/admin/tenant-checkpoints/runs/run-1')) return Response.json(RUN);
      if (url.endsWith('/admin/tenant-checkpoints/archives')) return Response.json(calls.some((call) => call.url.includes('/recover-tenant')) ? archivesAfterRecovery ?? archives : archives);
      if (url.endsWith('/admin/tenant-checkpoints/archives/adopt')) return Response.json(CHECKPOINT, { status: 202 });
      if (url.includes('/recover-tenant')) {
        return recoverResponse
          ? recoverResponse()
          : Response.json({ tenantId: 't-9', tenantKey: 'lost-clinic', tenantName: 'Lost Clinic', checkpointId: 'cp-9', notRestored: ['Audit history', 'Provider secrets'] }, { status: 201 });
      }
      if (url.includes('/admin/tenants/t-9/checkpoints/cp-9')) return Response.json(CHECKPOINT);
      throw new Error(`Unhandled fetch: ${method} ${url}`);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PlatformCheckpointsScreen', () => {
  it('shows the heading and skeletons while loading, never a spinner or text', async () => {
    stubFetch({ hang: true });
    renderWithProviders(<PlatformCheckpointsScreen />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Checkpoints across tenants' })).toBeDefined();
    expect(screen.queryByText(/loading/i)).toBeNull();
    expect(document.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  describe('runs', () => {
    async function openConfirm() {
      renderWithProviders(<PlatformCheckpointsScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /Checkpoint all tenants/ }));
      return screen.findByRole('alertdialog');
    }

    it('confirms with Include media on by default, says exports run one at a time, and sends includesMedia', async () => {
      const calls = stubFetch();
      const dialog = await openConfirm();
      const media = within(dialog).getByRole('switch', { name: 'Include media' });
      expect(media.getAttribute('aria-checked')).toBe('true');
      expect(dialog.textContent).toMatch(/one at a time/i);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
      await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
      expect(calls.find((call) => call.method === 'POST')).toMatchObject({ url: '/api/hope/admin/tenant-checkpoints/runs', body: { includesMedia: true } });
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
    });

    it('sends includesMedia false when the switch is turned off', async () => {
      const calls = stubFetch();
      const dialog = await openConfirm();
      fireEvent.click(within(dialog).getByRole('switch', { name: 'Include media' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
      await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ includesMedia: false });
    });

    it('explains a 409 busy answer inside the dialog and keeps it open', async () => {
      stubFetch({
        startResponse: () => Response.json({ statusCode: 409, code: 'TENANT_CHECKPOINT_BULK_BUSY', message: 'busy' }, { status: 409 }),
      });
      const dialog = await openConfirm();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Start run' }));
      expect((await within(dialog).findByRole('alert')).textContent).toMatch(/already in progress/i);
      expect(screen.getByRole('alertdialog')).toBeDefined();
    });

    it('lists recent runs and shows a skipped tenant as skipped with its reason, not as an error', async () => {
      stubFetch();
      renderWithProviders(<PlatformCheckpointsScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /Run started/ }));
      const busyRow = (await screen.findByText('Busy Hospital')).closest('tr') as HTMLElement;
      expect(within(busyRow).getByText('Skipped')).toBeDefined();
      expect(busyRow.textContent).toContain('TENANT_BUSY');
      expect(within(busyRow).queryByText('Failed')).toBeNull();
      const brokenRow = screen.getByText('Broken Org').closest('tr') as HTMLElement;
      expect(within(brokenRow).getByText('Failed')).toBeDefined();
      expect(brokenRow.textContent).toContain('EXPORT_FAILED');
    });
  });

  describe('recovery', () => {
    it('marks archive details as unverified and adopts through the adopt route', async () => {
      const calls = stubFetch();
      renderWithProviders(<PlatformCheckpointsScreen />);
      expect(await screen.findByText('lost-clinic')).toBeDefined();
      expect(screen.getByText(/Unverified until adopted/i)).toBeDefined();
      fireEvent.click(screen.getByRole('button', { name: /Adopt/ }));
      await waitFor(() => expect(calls.some((call) => call.url.endsWith('/archives/adopt'))).toBe(true));
      expect(calls.find((call) => call.url.endsWith('/archives/adopt'))).toMatchObject({ method: 'POST', body: { objectKey: ARCHIVE.objectKey } });
    });

    it('recovers a missing tenant with the password and the typed key, then lists what was not restored', async () => {
      const calls = stubFetch({ archives: [VERIFIED] });
      renderWithProviders(<PlatformCheckpointsScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /Recover tenant/ }));
      const dialog = await screen.findByRole('dialog');
      const submit = within(dialog).getByRole('button', { name: 'Recover tenant' }) as HTMLButtonElement;
      expect(submit.disabled).toBe(true);
      fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: 'pw' } });
      fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'lost-clinic' } });
      expect(submit.disabled).toBe(false);
      fireEvent.click(submit);
      expect(await within(dialog).findByText('Provider secrets')).toBeDefined();
      expect(within(dialog).getByText('Audit history')).toBeDefined();
      expect(dialog.textContent).toMatch(/restore all categories next/i);
      expect(dialog.textContent).toMatch(/reset their password/i);
      expect(calls.find((call) => call.url.includes('/recover-tenant'))).toMatchObject({
        url: '/api/hope/admin/tenant-checkpoints/cp-9/recover-tenant',
        body: { password: 'pw', confirmationName: 'lost-clinic' },
      });
    });

    it('keeps the result on screen after the recovered archive leaves the list', async () => {
      stubFetch({ archives: [VERIFIED], archivesAfterRecovery: [] });
      renderWithProviders(<PlatformCheckpointsScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /Recover tenant/ }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: 'pw' } });
      fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'lost-clinic' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Recover tenant' }));
      await screen.findByText('Nothing to recover');
      expect(screen.getByText('Tenant recovered')).toBeDefined();
      expect(screen.getByText('Provider secrets')).toBeDefined();
    });

    it('shows a wrong-password rejection inside the dialog', async () => {
      stubFetch({ archives: [VERIFIED], recoverResponse: () => Response.json({ statusCode: 401, message: 'Password is incorrect' }, { status: 401 }) });
      renderWithProviders(<PlatformCheckpointsScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /Recover tenant/ }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: 'bad' } });
      fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'lost-clinic' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Recover tenant' }));
      expect((await within(dialog).findByRole('alert')).textContent).toContain('Password is incorrect');
    });

    it('takes every action from the server, so a reload never loses the way to recovery', async () => {
      stubFetch({ archives: [VERIFIED] });
      renderWithProviders(<PlatformCheckpointsScreen />);
      expect(await screen.findByRole('button', { name: /Recover tenant/ })).toBeDefined();
      expect(screen.getByText('Verified')).toBeDefined();
      expect(screen.queryByRole('button', { name: /Adopt/ })).toBeNull();
    });

    it('offers no action while an archive is verifying', async () => {
      stubFetch({ archives: [{ ...ARCHIVE, checkpointStatus: 'RUNNING' }] });
      renderWithProviders(<PlatformCheckpointsScreen />);
      expect(await screen.findByText('Verifying')).toBeDefined();
      expect(screen.queryByRole('button', { name: /Adopt|Recover tenant|Try again/ })).toBeNull();
    });

    it('shows why an archive was refused and lets the admin try again', async () => {
      const calls = stubFetch({ archives: [{ ...ARCHIVE, checkpointStatus: 'FAILED', failureReason: 'SIGNATURE_INVALID' }] });
      renderWithProviders(<PlatformCheckpointsScreen />);
      expect(await screen.findByText(/SIGNATURE_INVALID/)).toBeDefined();
      fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
      await waitFor(() => expect(calls.some((call) => call.url.endsWith('/archives/adopt'))).toBe(true));
    });

    it('offers no recovery for a verified archive whose tenant exists', async () => {
      stubFetch({ archives: [{ ...VERIFIED, tenantExists: true }] });
      renderWithProviders(<PlatformCheckpointsScreen />);
      await screen.findByText('Verified');
      expect(screen.queryByRole('button', { name: /Recover tenant/ })).toBeNull();
    });

    it('offers an upload for a missing tenant', async () => {
      stubFetch();
      renderWithProviders(<PlatformCheckpointsScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /Upload archive for a missing tenant/ }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByLabelText(/Tenant id/)).toBeDefined();
      expect(within(dialog).getByLabelText(/Archive file/)).toBeDefined();
    });
  });
});
