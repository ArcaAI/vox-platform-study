/**
 * TASK-1178 AC-4 — New vLLM instance: Model → Service → Placement & reservation → Review (reason
 * required). Only published models vLLM can serve are pickable; the rest are shown disabled with
 * the reason. Create = the existing `PUT vllm/pools/:pool`, the model pin (`POST vllm/load`), then
 * `PUT vllm/placement`; a GPU_CAPACITY_EXCEEDED refusal stays inline; the progress view follows the
 * placement lifecycle, failed pipeline included.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { NewInstanceSheet } from '../new-instance/new-instance-sheet';
import { makePlacementRequest, refusal } from './vllm-test-data';
import { PLACEMENT_VIEW, readRoutes, stubFetch, writes, type Call } from './task1178-c2-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function writeRoutes(placementAnswer: (call: Call) => unknown) {
  return (call: Call) => {
    if (call.method === 'PUT' && call.path === 'admin/model-residency/vllm/pools/chat') {
      return { outcome: 'created', pool: 'chat', config: null, capacity: 'checked', checkedGpus: [2], unavailableGpus: [] };
    }
    if (call.method === 'POST' && call.path === 'admin/model-residency/vllm/load') {
      return { outcome: 'pinned', pool: 'chat', modelRef: 'qwen3-8b', pins: ['qwen3-8b'], evict: [], heartbeat: 'live', replicas: [] };
    }
    if (call.method === 'PUT' && call.path === 'admin/model-residency/vllm/placement') return placementAnswer(call);
    return readRoutes(call);
  };
}

const requested = () => ({
  outcome: 'requested',
  request: makePlacementRequest({ requestId: 'pl_4c1e90', status: 'requested', commitSha: null, placement: null }),
  capacity: 'checked',
  checkedGpus: [2],
  unavailableGpus: [],
  actions: [],
  keptFiles: [],
});

function stepTexts(sheet: HTMLElement) {
  const list = within(sheet).getByRole('list', { name: 'Placement request progress' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => (item.textContent ?? '').replace(/\s+/g, ' ').trim());
}

function open() {
  renderWithProviders(<NewInstanceSheet open onOpenChange={() => undefined} />);
  return screen.getByRole('dialog', { name: 'New vLLM instance' });
}

async function walkToReview(sheet: HTMLElement) {
  fireEvent.click(await within(sheet).findByRole('radio', { name: /qwen3-8b/ }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));
  fireEvent.click(within(sheet).getByRole('radio', { name: /New pool/ }));
  fireEvent.change(within(sheet).getByLabelText('Pool name'), { target: { value: 'chat' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));
  fireEvent.click(await within(sheet).findByRole('radio', { name: /GPU 2/ }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));
}

describe('NewInstanceSheet — step 1, the model', () => {
  it('offers only published vLLM models and shows the others disabled with the reason', async () => {
    stubFetch(readRoutes);
    const sheet = open();
    const qwen = await within(sheet).findByRole('radio', { name: /qwen3-8b/ });
    expect(qwen.hasAttribute('disabled')).toBe(false);
    expect(within(sheet).getByRole('radio', { name: /whisper-large-v3/ }).hasAttribute('disabled')).toBe(false);

    const gguf = within(sheet).getByRole('radio', { name: /medgemma-7b-q4/ });
    expect(gguf.hasAttribute('disabled')).toBe(true);
    expect(within(sheet).getByTestId('registry-model-medgemma-7b-q4').textContent).toContain('GGUF weights.');
    expect(within(sheet).getByTestId('registry-model-medgemma-7b-q4').textContent).toContain('Use LM Studio or llama.cpp');

    expect(within(sheet).getByRole('radio', { name: /whisper-medium-ml/ }).hasAttribute('disabled')).toBe(true);
    expect(within(sheet).getByTestId('registry-model-whisper-medium-ml').textContent).toContain('Publish in Model registry first');

    expect(within(sheet).getByRole('radio', { name: /indic-parler-tts/ }).hasAttribute('disabled')).toBe(true);
    expect(within(sheet).getByTestId('registry-model-indic-parler-tts').textContent).toContain('Not served by vLLM');
  });

  it('has no axe violations on the model step', async () => {
    stubFetch(readRoutes);
    const sheet = open();
    await within(sheet).findByRole('radio', { name: /qwen3-8b/ });
    expect(await axe(sheet)).toHaveNoViolations();
  });

  it('cannot continue before a model is picked', async () => {
    stubFetch(readRoutes);
    const sheet = open();
    await within(sheet).findByRole('radio', { name: /qwen3-8b/ });
    expect(within(sheet).getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('NewInstanceSheet — service, placement and review', () => {
  it('disables a pool that serves another task and fit-checks every card before → after', async () => {
    stubFetch(readRoutes);
    const sheet = open();
    fireEvent.click(await within(sheet).findByRole('radio', { name: /qwen3-8b/ }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));

    const asr = within(sheet).getByRole('radio', { name: /vLLM · asr/ });
    expect(asr.hasAttribute('disabled')).toBe(true);
    expect(within(sheet).getByText(/qwen3-8b is a text generation model; asr serves speech-to-text only/)).toBeDefined();

    fireEvent.click(within(sheet).getByRole('radio', { name: /New pool/ }));
    fireEvent.change(within(sheet).getByLabelText('Pool name'), { target: { value: 'chat' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));

    expect((await within(sheet).findByLabelText(/VRAM reserved per replica/) as HTMLInputElement).value).toBe('22');
    const gpu0 = within(sheet).getByTestId('fit-card-0');
    expect(gpu0.textContent).toContain('Does not fit');
    expect(gpu0.textContent).toContain('26.5 → 48.5 / 40 GiB');
    expect(within(sheet).getByRole('radio', { name: /GPU 0/ }).hasAttribute('disabled')).toBe(true);
    expect(within(sheet).getByTestId('fit-card-1').textContent).toContain('Over headroom');
    expect(within(sheet).getByTestId('fit-card-2').textContent).toContain('Fits');
    expect(within(sheet).getByTestId('fit-card-2').textContent).toContain('9.1 → 31.1 / 48 GiB');
  });

  it('needs a reason, then saves the pool, pins the model and opens one placement request', async () => {
    const calls = stubFetch(writeRoutes(requested));
    const sheet = open();
    await walkToReview(sheet);

    const create = within(sheet).getByRole('button', { name: 'Create instance' });
    expect(create.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'Local text generation for the pre-summary pilot' } });
    fireEvent.click(create);

    await within(sheet).findByRole('list', { name: 'Placement request progress' });
    expect(writes(calls)).toEqual(['PUT admin/model-residency/vllm/pools/chat', 'POST admin/model-residency/vllm/load', 'PUT admin/model-residency/vllm/placement']);
    const [pool, pin, placement] = calls.filter((c) => c.method !== 'GET');
    expect(pool?.body).toEqual({ acceptedKinds: ['llm'], vramBudgetGiB: 22, maxResidentEngines: 1, reason: 'Local text generation for the pre-summary pilot' });
    expect(pin?.body).toEqual({ modelRef: 'qwen3-8b', pool: 'chat', reason: 'Local text generation for the pre-summary pilot' });
    expect(placement?.body).toEqual({
      placement: { ...PLACEMENT_VIEW.placement, chat: { instances: [{ gpu: 2, replicas: 1 }] } },
      reason: 'Local text generation for the pre-summary pilot',
    });
    expect(stepTexts(sheet)[0]).toContain('Requested — in progress');
  });

  it('shows GPU_CAPACITY_EXCEEDED inline and stays on the review', async () => {
    stubFetch(
      writeRoutes(() =>
        refusal(409, {
          code: 'GPU_CAPACITY_EXCEEDED',
          message: 'over',
          cards: [{ gpu: 2, uuid: 'GPU-2', name: 'NVIDIA L40S 48GB', totalGiB: 48, poolsGiB: 22, pools: [], otherWorkloadsPeakGiB: 26, headroomGiB: 4, requiredGiB: 52, overByGiB: 4 }],
        }),
      ),
    );
    const sheet = open();
    await walkToReview(sheet);
    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'Pilot' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create instance' }));

    const alert = await within(sheet).findByRole('alert');
    expect(alert.textContent).toContain("Doesn't fit on the GPU");
    expect(alert.textContent).toContain('GPU_CAPACITY_EXCEEDED');
    expect(alert.textContent).toContain('over by 4 GiB');
    expect(within(sheet).getByRole('button', { name: 'Create instance' })).toBeDefined();
  });

  it('follows a failed pipeline in the progress view', async () => {
    stubFetch(
      writeRoutes(() => ({
        ...requested(),
        request: makePlacementRequest({ requestId: 'pl_4c1e90', status: 'failed', mergeCommitSha: null, failureReason: 'GPU 1 reservation is past the headroom limit' }),
      })),
    );
    const sheet = open();
    await walkToReview(sheet);
    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'Pilot' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create instance' }));

    await waitFor(() => expect(within(sheet).getByTestId('vllm-placement-failure').textContent).toContain('GPU 1 reservation is past the headroom limit'));
    expect(stepTexts(sheet)[2]).toContain('Merged — failed');
  });
});

describe('NewInstanceSheet — initial model', () => {
  it('pre-selects the model it was opened for', async () => {
    stubFetch(readRoutes);
    renderWithProviders(<NewInstanceSheet open onOpenChange={() => undefined} initialModel="whisper-large-v3" />);
    const radio = await screen.findByRole('radio', { name: /whisper-large-v3/ });
    expect(radio.getAttribute('aria-checked')).toBe('true');
  });
});
