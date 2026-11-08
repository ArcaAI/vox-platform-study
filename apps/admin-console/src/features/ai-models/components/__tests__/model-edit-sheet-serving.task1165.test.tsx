/**
 * TASK-1165 lane C (AC-4, console half) — the Serving tab of a vLLM-served model: client bounds
 * (vramGiB ≤ 80, maxNumSeqs ≤ 1024), every pool budget that pins the model next to the field, the
 * measured load time where the vLLM view exposes it, and the server refusals by name
 * (VRAM_BUDGET_EXCEEDED, GPU_CAPACITY_EXCEEDED) inline.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { makePool, makeReplica, makeView } from '@/features/model-residency/components/__tests__/vllm-test-data';
import type { AiModel } from '../../api/types';
import { ModelEditSheet } from '../model-edit-sheet';
import { BASE_MODEL, lifecycle, stubFetch, type RecordedCall } from './fixtures.task1019';

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SLUG = 'arcaai-whisper-large-ml-en-vllm';
const VLLM_ROW: AiModel = {
  ...BASE_MODEL,
  slug: SLUG,
  servedBy: 'vllm',
  lifecycle: lifecycle('SERVING'),
  servingFacts: { vramGiB: 5, maxNumSeqs: 64, enforceEager: false },
};

const VIEW = makeView({
  pools: [
    makePool({
      pool: 'asr',
      vramBudgetGiB: 6,
      pins: [SLUG],
      replicas: [makeReplica({ loaded: [{ runtimeKey: 'k', slug: SLUG, kind: 'asr', vramGiB: 5, pinned: true, inFlight: 0, loadSeconds: 105.012, shape: null }] })],
    }),
    makePool({ pool: 'asr-gpu1', vramBudgetGiB: 8, pins: [SLUG], replicas: [] }),
    makePool({ pool: 'default', vramBudgetGiB: 20, pins: [], replicas: [] }),
  ],
});

function serve(row: AiModel, patch?: () => Response): RecordedCall[] {
  return stubFetch((url, method) => {
    if (method === 'PATCH') return patch ? patch() : Response.json({ ...row, version: row.version + 1 }, { headers: { etag: `"${row.version + 1}"` } });
    if (url.endsWith('/admin/model-residency/vllm')) return Response.json(VIEW);
    if (url.endsWith('/download')) return Response.json({ status: 'DOWNLOADED', localPath: null });
    return Response.json(row, { headers: { etag: `"${row.version}"` } });
  });
}

async function openServing(row: AiModel) {
  renderWithProviders(<ModelEditSheet open onOpenChange={() => {}} modelId={row.id} />);
  const dialog = await screen.findByRole('dialog', { name: 'Edit model' });
  await within(dialog).findByDisplayValue(row.name);
  const tab = within(dialog).getByRole('tab', { name: 'Serving' });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
  return dialog;
}

describe('ModelEditSheet — Serving tab (TASK-1165)', () => {
  it('bounds VRAM at 80 GiB and concurrent sequences at 1024 before sending', async () => {
    serve(VLLM_ROW);
    const dialog = await openServing(VLLM_ROW);
    fireEvent.change(within(dialog).getByLabelText(/^VRAM/), { target: { value: '81' } });
    expect(within(dialog).getByText('VRAM must be greater than 0 and at most 80 GiB.')).toBeDefined();
    fireEvent.change(within(dialog).getByLabelText(/^VRAM/), { target: { value: '6' } });
    fireEvent.change(within(dialog).getByLabelText(/^Max concurrent sequences/), { target: { value: '1025' } });
    expect(within(dialog).getByText('Concurrent sequences must be a whole number from 1 to 1024.')).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Save changes' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows each pool budget that pins the model, and the measured load time', async () => {
    serve(VLLM_ROW);
    const dialog = await openServing(VLLM_ROW);
    const pins = await within(dialog).findByRole('list', { name: 'Pools that pin this model' });
    expect(pins.textContent).toContain('Pool asr · budget 6 GiB');
    expect(pins.textContent).toContain('Pool asr-gpu1 · budget 8 GiB');
    expect(pins.textContent).not.toContain('default');
    expect(within(dialog).getByText('Last load took 105 s on hope-vllm-asr-7c9d8f6b5-aaaaa.')).toBeDefined();
  });

  it('warns when the new size is over a pinning pool budget (the gateway will refuse it)', async () => {
    serve(VLLM_ROW);
    const dialog = await openServing(VLLM_ROW);
    await within(dialog).findByRole('list', { name: 'Pools that pin this model' });
    fireEvent.change(within(dialog).getByLabelText(/^VRAM/), { target: { value: '7' } });
    expect(within(dialog).getByText('Over the 6 GiB budget of pool asr; the save will be refused (VRAM_BUDGET_EXCEEDED).')).toBeDefined();
  });

  it('names VRAM_BUDGET_EXCEEDED inline with its numbers', async () => {
    serve(VLLM_ROW, () =>
      Response.json(
        { statusCode: 409, code: 'VRAM_BUDGET_EXCEEDED', message: 'm', pool: 'asr', modelRef: SLUG, vramGiB: 7, vramBudgetGiB: 6 },
        { status: 409 },
      ),
    );
    const dialog = await openServing(VLLM_ROW);
    fireEvent.change(within(dialog).getByLabelText(/^VRAM/), { target: { value: '7' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('VRAM_BUDGET_EXCEEDED');
    expect(alert.textContent).toContain(`${SLUG} needs 7 GiB; pool asr would have a budget of 6 GiB.`);
  });

  it('names GPU_CAPACITY_EXCEEDED inline with the card and its numbers', async () => {
    serve(VLLM_ROW, () =>
      Response.json(
        {
          statusCode: 409,
          code: 'GPU_CAPACITY_EXCEEDED',
          message: 'm',
          cards: [
            {
              gpu: 0,
              uuid: null,
              name: 'NVIDIA RTX 2000 Ada',
              totalGiB: 16,
              poolsGiB: 6,
              pools: [],
              otherWorkloadsPeakGiB: 10,
              headroomGiB: 1,
              requiredGiB: 17,
              overByGiB: 1,
            },
          ],
        },
        { status: 409 },
      ),
    );
    const dialog = await openServing(VLLM_ROW);
    fireEvent.change(within(dialog).getByLabelText(/^VRAM/), { target: { value: '6' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('GPU_CAPACITY_EXCEEDED');
    expect(alert.textContent).toContain('GPU 0 (NVIDIA RTX 2000 Ada): needs 17 GiB — pools 6 + other workloads 10 (24 h peak) + headroom 1 — of 16 GiB; over by 1 GiB.');
  });

  it('does not read the vLLM view for a model vLLM does not serve', async () => {
    const calls = serve({ ...VLLM_ROW, servedBy: 'stt' });
    await openServing({ ...VLLM_ROW, servedBy: 'stt' });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls.some((call) => call.url.endsWith('/admin/model-residency/vllm'))).toBe(false);
  });
});
