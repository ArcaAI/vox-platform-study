/**
 * TASK-1178 AC-6/7/8 — the service sheet's Scaling tab: Manual | Autoscale, the policy editor
 * validated like C-4 (0 ≤ min ≤ max ≤ 16, target > 0, windows 30..3600 s), the "no autoscaler"
 * banner, the recommendation card, and a manual replica change per card with a fit check that
 * becomes ONE placement request.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ServiceScalingTab } from '../scaling/service-scaling-tab';
import { AUTOSCALE, AUTOSCALE_NONE, AUTOSCALE_PUT_BODY, readRoutes, serviceRow, stubFetch, writes, type Call } from './task1178-c2-test-data';
import { makePlacementRequest } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const AUTOSCALE_PATH = 'admin/model-residency/vllm/pools/asr/autoscale';

function routes(view = AUTOSCALE) {
  return (call: Call) => {
    if (call.path === AUTOSCALE_PATH) return call.method === 'PUT' ? { ...view, policy: { ...call.body, reason: undefined } } : view;
    if (call.method === 'PUT' && call.path === 'admin/model-residency/vllm/placement') {
      return { outcome: 'requested', request: makePlacementRequest({ status: 'requested' }), capacity: 'checked', checkedGpus: [2], unavailableGpus: [], actions: [], keptFiles: [] };
    }
    return readRoutes(call);
  };
}

function renderTab(key = 'vllm:asr') {
  renderWithProviders(<ServiceScalingTab service={serviceRow(key)} />);
}

describe('ServiceScalingTab — banner and recommendation', () => {
  it('says no autoscaler runs and shows the recommendation with replicas, fit and card hint', async () => {
    stubFetch(routes());
    renderTab();
    expect(await screen.findByText(/No autoscaler runs on this cluster\. The policy is saved and drives recommendations; replicas change only when you apply them\./)).toBeDefined();
    const card = await screen.findByTestId('autoscale-recommendation');
    expect(card.textContent).toContain('Scale up recommended');
    expect(card.textContent).toContain('Asks for 3 replicas');
    expect(card.textContent).toContain('3 fit now');
    expect(card.textContent).toContain('Add a replica on GPU 2 (38.9 GiB free)');
    expect(card.textContent).toContain(AUTOSCALE.recommendation.reason);
    expect(card.textContent).toContain('1.44 s');
  });

  it('with no saved policy, says so and recommends no change', async () => {
    stubFetch(routes({ ...AUTOSCALE_NONE, pool: 'asr' }));
    renderTab();
    const card = await screen.findByTestId('autoscale-recommendation');
    expect(card.textContent).toContain('No change recommended');
    expect(card.textContent).toContain('No autoscale policy is saved for this pool.');
    expect(screen.getByRole('radio', { name: 'Manual' }).getAttribute('aria-checked')).toBe('true');
  });

  it('has no axe violations', async () => {
    stubFetch(routes());
    const { container } = renderWithProviders(<ServiceScalingTab service={serviceRow('vllm:asr')} />);
    await screen.findByTestId('replica-card-2');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('tells a non-vLLM service that scaling is per vLLM pool', () => {
    stubFetch(routes());
    renderTab('stt');
    expect(screen.getByText(/Scaling is set per vLLM pool/)).toBeDefined();
  });
});

describe('ServiceScalingTab — the policy editor', () => {
  it('loads the saved policy', async () => {
    stubFetch(routes());
    renderTab();
    expect(((await screen.findByLabelText('Min replicas')) as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('Max replicas') as HTMLInputElement).value).toBe('3');
    expect((screen.getByLabelText(/^Target/) as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText(/Scale up after/) as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText(/Scale down after/) as HTMLInputElement).value).toBe('15');
    expect(screen.getByRole('radio', { name: 'Autoscale' }).getAttribute('aria-checked')).toBe('true');
  });

  it.each([
    ['Min replicas', '4', 'Min replicas must not be more than max replicas.'],
    ['Max replicas', '17', 'Max replicas must be a whole number from 0 to 16.'],
    ['Min replicas', '-1', 'Min replicas must be a whole number from 0 to 16.'],
    ['Target', '0', 'The target must be greater than 0.'],
    ['Scale up after', '0.2', 'Between 0.5 and 60 minutes.'],
    ['Scale down after', '61', 'Between 0.5 and 60 minutes.'],
  ])('refuses %s = %s', async (label, value, message) => {
    stubFetch(routes());
    renderTab();
    const input = await screen.findByLabelText(new RegExp(`^${label}`));
    fireEvent.change(input, { target: { value } });
    fireEvent.change(screen.getByLabelText(/Reason for the policy/), { target: { value: 'x' } });
    expect(screen.getByText(message)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Save policy' }).hasAttribute('disabled')).toBe(true);
  });

  it('needs a reason, then PUTs the policy with it', async () => {
    const calls = stubFetch(routes());
    renderTab();
    await screen.findByLabelText('Min replicas');
    const save = screen.getByRole('button', { name: 'Save policy' });
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText(/Reason for the policy/), { target: { value: AUTOSCALE_PUT_BODY.reason } });
    fireEvent.click(save);
    await waitFor(() => expect(writes(calls)).toEqual([`PUT ${AUTOSCALE_PATH}`]));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual(AUTOSCALE_PUT_BODY);
  });
});

describe('ServiceScalingTab — manual replicas per card', () => {
  it('fit-checks the change per card and applies it as one placement request', async () => {
    const calls = stubFetch(routes());
    renderTab();
    const editor = await screen.findByRole('region', { name: 'Replicas per card' });
    const gpu2 = await within(editor).findByTestId('replica-card-2');
    fireEvent.click(within(gpu2).getByRole('button', { name: 'Add a replica on GPU 2' }));
    expect(gpu2.textContent).toContain('9.1 → 19.1 / 48 GiB');
    expect(gpu2.textContent).toContain('Fits');
    expect(within(editor).getByText('Replicas 2 → 3')).toBeDefined();

    const apply = within(editor).getByRole('button', { name: 'Apply replicas' });
    expect(apply.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(editor).getByLabelText(/Reason for the change/), { target: { value: 'Clinic peak' } });
    fireEvent.click(apply);

    await waitFor(() => expect(writes(calls)).toEqual(['PUT admin/model-residency/vllm/placement']));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      placement: { asr: { instances: [{ gpu: 0, replicas: 1 }, { gpu: 1, replicas: 1 }, { gpu: 2, replicas: 1 }] } },
      reason: 'Clinic peak',
    });
  });

  it('blocks a card the change does not fit on', async () => {
    stubFetch(routes());
    renderTab();
    const gpu0 = await screen.findByTestId('replica-card-0');
    fireEvent.click(within(gpu0).getByRole('button', { name: 'Add a replica on GPU 0' }));
    fireEvent.click(within(gpu0).getByRole('button', { name: 'Add a replica on GPU 0' }));
    expect(gpu0.textContent).toContain('Does not fit');
    fireEvent.change(screen.getByLabelText(/Reason for the change/), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: 'Apply replicas' }).hasAttribute('disabled')).toBe(true);
  });
});
