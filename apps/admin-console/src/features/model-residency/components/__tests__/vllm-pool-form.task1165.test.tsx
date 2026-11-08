/**
 * TASK-1165 lane C (AC-2, console half) — the per-field pool form that replaces the raw `vllm.pools`
 * JSON: create and edit (kinds, budget, max engines, reason), the capacity refusal shown inline with
 * its numbers, `force` after GPU_INVENTORY_UNAVAILABLE, and delete with a confirmation (POOL_IN_USE).
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { VllmPoolDeleteDialog, VllmPoolFormDialog } from '../vllm-pool-form';
import { makePool, refusal } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

function stubFetch(handle: (call: Call) => Response | unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const result = handle(call);
      if (result === undefined) throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
  return calls;
}

const POOL_URL = '/api/hope/admin/model-residency/vllm/pools/';
const saved = (pool: string) => ({
  outcome: 'updated',
  pool,
  config: { acceptedKinds: ['asr'], vramBudgetGiB: 8, maxResidentEngines: 2, pins: [], evict: [], inflightFactor: null },
  capacity: 'checked',
  checkedGpus: [0],
  unavailableGpus: [],
});

const CAPACITY = {
  code: 'GPU_CAPACITY_EXCEEDED',
  message: 'GPU 0 (NVIDIA RTX 2000 Ada) would need 18 GiB',
  cards: [
    {
      gpu: 0,
      uuid: 'GPU-x',
      name: 'NVIDIA RTX 2000 Ada',
      totalGiB: 16,
      poolsGiB: 14,
      pools: [{ pool: 'asr', replicas: 2, vramBudgetGiB: 7 }],
      otherWorkloadsPeakGiB: 3,
      headroomGiB: 1,
      requiredGiB: 18,
      overByGiB: 2,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function openEdit(onSaved = vi.fn()) {
  renderWithProviders(<VllmPoolFormDialog open onOpenChange={() => undefined} pool={makePool()} onSaved={onSaved} />);
  return screen.getByRole('dialog', { name: 'Edit pool asr' });
}

describe('VllmPoolFormDialog — edit', () => {
  it('is pre-filled from the pool and PUTs only the form fields (pins / evict stay with the residency routes)', async () => {
    const calls = stubFetch((call) => (call.url.startsWith(POOL_URL) ? saved('asr') : undefined));
    const onSaved = vi.fn();
    const dialog = openEdit(onSaved);
    expect((within(dialog).getByLabelText('VRAM budget per replica (GiB)') as HTMLInputElement).value).toBe('40');
    expect((within(dialog).getByLabelText('Max resident engines') as HTMLInputElement).value).toBe('3');
    expect((within(dialog).getByRole('checkbox', { name: 'asr' }) as HTMLButtonElement).getAttribute('aria-checked')).toBe('true');
    // No raw JSON anywhere.
    expect(within(dialog).queryByRole('textbox', { name: /json/i })).toBeNull();

    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '8' } });
    fireEvent.change(within(dialog).getByLabelText('Max resident engines'), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'fit two pools on GPU 0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save pool' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.url).toBe(`${POOL_URL}asr`);
    expect(put?.body).toEqual({ acceptedKinds: ['asr'], vramBudgetGiB: 8, maxResidentEngines: 2, reason: 'fit two pools on GPU 0' });
  });

  it('refuses a budget that is not a positive number, and a non-integer engine count, before sending', () => {
    stubFetch(() => undefined);
    const dialog = openEdit();
    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '0' } });
    expect(within(dialog).getByText('The budget must be a number greater than 0.')).toBeDefined();
    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '6' } });
    fireEvent.change(within(dialog).getByLabelText('Max resident engines'), { target: { value: '1.5' } });
    expect(within(dialog).getByText('Max resident engines must be a whole number of at least 1.')).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Save pool' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows GPU_CAPACITY_EXCEEDED inline with the card and every number, and keeps the dialog open', async () => {
    stubFetch((call) => (call.url.startsWith(POOL_URL) ? refusal(409, CAPACITY) : undefined));
    const dialog = openEdit();
    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '7' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save pool' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('GPU_CAPACITY_EXCEEDED');
    expect(alert.textContent).toContain("Doesn't fit on the GPU");
    expect(alert.textContent).toContain(
      'GPU 0 (NVIDIA RTX 2000 Ada): needs 18 GiB — pools 14 + other workloads 3 (24 h peak) + headroom 1 — of 16 GiB; over by 2 GiB.',
    );
    expect(within(dialog).queryByRole('button', { name: 'Apply without a capacity check' })).toBeNull();
  });

  it('offers force after GPU_INVENTORY_UNAVAILABLE; force needs a reason and is sent with it', async () => {
    const calls = stubFetch((call) => {
      if (!call.url.startsWith(POOL_URL)) return undefined;
      return call.body?.force
        ? saved('asr')
        : refusal(409, { code: 'GPU_INVENTORY_UNAVAILABLE', message: 'Cannot measure GPU 1 (no DCGM reading)', gpus: [{ gpu: 1, reason: 'dcgm' }] });
    });
    const onSaved = vi.fn();
    const dialog = openEdit(onSaved);
    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '44' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save pool' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('GPU_INVENTORY_UNAVAILABLE');
    expect(alert.textContent).toContain('GPU 1 (no DCGM reading)');

    const force = within(dialog).getByRole('button', { name: 'Apply without a capacity check' });
    expect(force.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'DCGM exporter down, card verified by hand' } });
    fireEvent.click(force);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(calls.filter((call) => call.method === 'PUT')[1].body).toEqual({
      acceptedKinds: ['asr'],
      vramBudgetGiB: 44,
      maxResidentEngines: 3,
      force: true,
      reason: 'DCGM exporter down, card verified by hand',
    });
  });

  it('names VRAM_BUDGET_EXCEEDED when a lower budget no longer holds a pinned model', async () => {
    stubFetch((call) =>
      call.url.startsWith(POOL_URL)
        ? refusal(409, { code: 'VRAM_BUDGET_EXCEEDED', message: 'm', pool: 'asr', modelRef: 'whisper-x', vramGiB: 12.5, vramBudgetGiB: 4 })
        : undefined,
    );
    const dialog = openEdit();
    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save pool' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('VRAM_BUDGET_EXCEEDED');
    expect(alert.textContent).toContain('whisper-x needs 12.5 GiB; pool asr would have a budget of 4 GiB.');
  });
});

describe('VllmPoolFormDialog — create', () => {
  it('asks for a valid name and at least one kind, then PUTs the new pool', async () => {
    const calls = stubFetch((call) => (call.url.startsWith(POOL_URL) ? { ...saved('asr-gpu1'), outcome: 'created' } : undefined));
    const onSaved = vi.fn();
    renderWithProviders(<VllmPoolFormDialog open onOpenChange={() => undefined} pool={null} onSaved={onSaved} />);
    const dialog = screen.getByRole('dialog', { name: 'New vLLM pool' });
    const save = within(dialog).getByRole('button', { name: 'Create pool' });
    expect(save.hasAttribute('disabled')).toBe(true);

    fireEvent.change(within(dialog).getByLabelText('Pool name'), { target: { value: 'ASR GPU1' } });
    expect(within(dialog).getByText('Lowercase letters, digits and hyphens; starts with a letter or digit.')).toBeDefined();
    fireEvent.change(within(dialog).getByLabelText('Pool name'), { target: { value: 'asr-gpu1' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'asr' }));
    fireEvent.change(within(dialog).getByLabelText('VRAM budget per replica (GiB)'), { target: { value: '6' } });
    fireEvent.change(within(dialog).getByLabelText('Max resident engines'), { target: { value: '1' } });
    fireEvent.click(save);

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.url).toBe(`${POOL_URL}asr-gpu1`);
    expect(put?.body).toEqual({ acceptedKinds: ['asr'], vramBudgetGiB: 6, maxResidentEngines: 1 });
  });

  it('has no axe violations', async () => {
    stubFetch(() => undefined);
    renderWithProviders(<VllmPoolFormDialog open onOpenChange={() => undefined} pool={null} onSaved={vi.fn()} />);
    expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations();
  });
});

describe('VllmPoolDeleteDialog', () => {
  it('asks to confirm, then DELETEs the pool', async () => {
    const calls = stubFetch((call) =>
      call.method === 'DELETE' ? { outcome: 'deleted', pool: 'default', config: null, capacity: 'not_required', checkedGpus: [], unavailableGpus: [] } : undefined,
    );
    const onDeleted = vi.fn();
    renderWithProviders(<VllmPoolDeleteDialog open onOpenChange={() => undefined} pool="default" onDeleted={onDeleted} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Delete pool default?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete pool' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(calls.find((call) => call.method === 'DELETE')?.url).toBe(`${POOL_URL}default`);
  });

  it('names POOL_IN_USE inline: remove the placement and pins first', async () => {
    stubFetch((call) =>
      call.method === 'DELETE' ? refusal(409, { code: 'POOL_IN_USE', message: 'm', pool: 'asr', placed: true, pins: ['whisper-x'] }) : undefined,
    );
    renderWithProviders(<VllmPoolDeleteDialog open onOpenChange={() => undefined} pool="asr" onDeleted={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Delete pool asr?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete pool' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('POOL_IN_USE');
    expect(alert.textContent).toContain('Pool asr is placed on a GPU and pins whisper-x. Remove its placement and pins first.');
  });
});
