/**
 * TASK-1084 — the drawer gains a History tab (read from the audit log) and its Pin / Unpin button is bound to the
 * runtime pin state the catalogue now reports (`residency.adminPinned` / `pinExpiresAt`), closing TASK-1080 C4 F02.
 */

import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { toast } from 'sonner';
import { formatDateTime } from '@/shared/format';
import { renderWithProviders } from '@/test/render';
import type { ResidencyCatalogueModel } from '../../api/types';
import { DEVICE, makeLoaded, makeService } from './fixtures';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const pinMutate = vi.fn();
vi.mock('../../api/hooks', () => ({
  useSaveResidencyPolicy: () => ({ mutate: vi.fn(), isPending: false }),
  usePinResidencyModel: () => ({ mutate: pinMutate, isPending: false }),
  useResetResidencyPolicy: () => ({ mutate: vi.fn(), isPending: false }),
}));
const getJson = vi.fn();
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/api')>()),
  getJson: (...args: unknown[]) => getJson(...args),
}));

import { ModelDetailDrawer } from '../model-detail-drawer';

/** Radix tabs activate on focus (automatic mode); focus then click mirrors a real click. */
function selectTab(name: string | RegExp) {
  const tab = screen.getByRole('tab', { name });
  fireEvent.focus(tab);
  fireEvent.click(tab);
}

function pinned(pin: { adminPinned: boolean; pinExpiresAt?: string | null }, overrides: Partial<ResidencyCatalogueModel> = {}) {
  const base = makeLoaded();
  return makeLoaded({ residency: { ...base.residency!, ...pin }, ...overrides });
}

function renderDrawer(model: ResidencyCatalogueModel) {
  return renderWithProviders(
    <ModelDetailDrawer
      open
      onOpenChange={vi.fn()}
      service={makeService(model)}
      model={model}
      devices={[DEVICE]}
      actionPending={false}
      onReload={vi.fn()}
      onLink={vi.fn()}
      onUnload={vi.fn()}
      onLoad={vi.fn()}
    />,
  );
}

beforeEach(() => {
  pinMutate.mockReset();
  getJson.mockReset();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});
afterEach(cleanup);

describe('ModelDetailDrawer — History tab', () => {
  it('offers Overview and History tabs, with Overview showing', () => {
    renderDrawer(makeLoaded());
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'History' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('heading', { name: 'Keep policy' })).toBeTruthy();
  });

  it('does not read the history until the tab is opened', async () => {
    getJson.mockResolvedValue({ data: [], nextCursor: null, hasMore: false, limit: 25 });
    renderDrawer(makeLoaded());
    expect(getJson).not.toHaveBeenCalled();
    selectTab('History');
    await screen.findByText('No history yet');
    expect(getJson).toHaveBeenCalledWith(
      'admin/model-residency/history',
      expect.objectContaining({ service: 'stt', modelKey: 'whisper-large-gguf' }),
    );
  });

  it('shows the model`s history in the tab', async () => {
    getJson.mockResolvedValue({
      data: [
        {
          id: 'e1',
          at: new Date(Date.now() - 5 * 60_000).toISOString(),
          actor: { kind: 'user', id: 'u-1', displayName: 'Tap Huynh' },
          action: 'model-residency.pin',
          service: 'stt',
          modelKey: 'whisper-large-gguf',
          device: null,
          reason: null,
          outcome: 'applied',
          detail: null,
          durationMs: null,
          operationId: null,
        },
      ],
      nextCursor: null,
      hasMore: false,
      limit: 25,
    });
    renderDrawer(makeLoaded());
    selectTab('History');
    const table = await screen.findByRole('table', { name: /residency history/i });
    expect(table.textContent).toMatch(/Pinned/);
    expect(table.textContent).toMatch(/Tap Huynh/);
  });

  it('a model with no key to look up (an unmatched instance) has no History tab', () => {
    renderDrawer(makeLoaded({ modelRef: '' }));
    expect(screen.queryByRole('tab', { name: 'History' })).toBeNull();
  });

  it('has no axe violations on the History tab', async () => {
    getJson.mockResolvedValue({ data: [], nextCursor: null, hasMore: false, limit: 25 });
    renderDrawer(makeLoaded());
    selectTab('History');
    await screen.findByText('No history yet');
    expect((await axe(screen.getByRole('dialog'))).violations).toEqual([]);
  });
});

describe('ModelDetailDrawer — Pin / Unpin bound to the runtime pin (TASK-1080 C4 F02)', () => {
  it('not pinned on the service: offers Pin, which pins', () => {
    renderDrawer(pinned({ adminPinned: false, pinExpiresAt: null }));
    fireEvent.click(screen.getByRole('button', { name: /pin on running service/i }));
    expect(pinMutate).toHaveBeenCalledWith({ service: 'stt', modelRef: 'whisper-large-gguf', pinned: true }, expect.any(Object));
  });

  it('a gateway that does not report the pin yet behaves as not pinned', () => {
    renderDrawer(makeLoaded());
    expect(screen.getByRole('button', { name: /pin on running service/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^unpin/i })).toBeNull();
  });

  it('pinned on the service: says so, offers Unpin, which unpins', () => {
    renderDrawer(pinned({ adminPinned: true, pinExpiresAt: null }));
    expect(screen.getByText(/Pinned on the running service/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /pin on running service/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^unpin/i }));
    expect(pinMutate).toHaveBeenCalledWith({ service: 'stt', modelRef: 'whisper-large-gguf', pinned: false }, expect.any(Object));
  });

  it('a pin with no expiry says it lasts until released or the model unloads', () => {
    renderDrawer(pinned({ adminPinned: true, pinExpiresAt: null }));
    expect(screen.getByText(/no expiry/i)).toBeTruthy();
  });

  it('a pin with an expiry shows when it lapses, in local time', () => {
    const at = '2026-10-21T18:00:00.000Z';
    renderDrawer(pinned({ adminPinned: true, pinExpiresAt: at }));
    expect(screen.getByText(new RegExp(`until ${formatDateTime(at).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))).toBeTruthy();
  });

  it('unpin success and failure are announced', async () => {
    pinMutate.mockImplementationOnce((_vars, opts) => opts.onSuccess());
    renderDrawer(pinned({ adminPinned: true }));
    fireEvent.click(screen.getByRole('button', { name: /^unpin/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Whisper Large unpinned.'));
    pinMutate.mockImplementationOnce((_vars, opts) => opts.onError(new Error('agent did not answer')));
    fireEvent.click(screen.getByRole('button', { name: /^unpin/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it('an always-loaded POLICY is still released through the policy: no Unpin, even when the service holds a pin', () => {
    const model = pinned(
      { adminPinned: true },
      {
        keepPolicy: {
          kind: 'always',
          label: 'Always loaded',
          reason: 'Used by a live-consultation agent',
          source: 'implicit-live-path',
          policyId: null,
          policyVersion: null,
          idleTtlSeconds: null,
        },
      },
    );
    renderDrawer(model);
    expect(screen.getByText(/Always-loaded policy/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /unpin/i })).toBeNull();
  });
});
