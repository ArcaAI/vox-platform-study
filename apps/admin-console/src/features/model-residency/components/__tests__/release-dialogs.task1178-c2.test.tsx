/**
 * TASK-1178 AC-5 — release confirms: remove instance, scale down, unload. Each states the memory
 * freed and who is affected (the C-2 rows whose `uses` names the service), and needs a reason. The
 * writes are the existing ones: placement for instances / replicas, unload for models.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { ReleaseTarget } from '../../api/workspace-types';
import { ReleaseDialog } from '../release/release-dialogs';
import { readRoutes, stubFetch, writes, type Call } from './task1178-c2-test-data';
import { makePlacementRequest } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function routes(call: Call): unknown {
  if (call.method === 'PUT' && call.path === 'admin/model-residency/vllm/placement') {
    return { outcome: 'requested', request: makePlacementRequest({ status: 'requested' }), capacity: 'checked', checkedGpus: [], unavailableGpus: [], actions: [], keptFiles: [] };
  }
  if (call.method === 'POST' && call.path === 'admin/model-residency/unload') return { outcome: 'unloaded', service: 'tts', modelRef: 'kokoro-82m' };
  if (call.method === 'POST' && call.path === 'admin/model-residency/vllm/unload') {
    return { outcome: 'evicted', pool: 'asr', modelRef: 'whisper-large-v3', pins: [], evict: ['whisper-large-v3'], heartbeat: 'live', replicas: [] };
  }
  return readRoutes(call);
}

function open(target: ReleaseTarget) {
  const onOpenChange = vi.fn();
  renderWithProviders(<ReleaseDialog open onOpenChange={onOpenChange} target={target} />);
  return { dialog: screen.getByRole('alertdialog'), onOpenChange };
}

async function confirm(dialog: HTMLElement, button: string, reason = 'Clinic hours are over') {
  const action = within(dialog).getByRole('button', { name: button });
  expect(action.hasAttribute('disabled')).toBe(true);
  expect(within(dialog).getByText('Enter a reason to continue.')).toBeDefined();
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: reason } });
  fireEvent.click(action);
}

describe('ReleaseDialog — remove instance', () => {
  it('states the memory freed and the services that use it, then drops the card from the placement', async () => {
    const calls = stubFetch(routes);
    const { dialog, onOpenChange } = open({ kind: 'instance', serviceKey: 'vllm:asr', cardIndex: 1 });
    expect(within(dialog).getByRole('heading', { name: 'Remove instance vLLM · asr' })).toBeDefined();
    await waitFor(() => expect(within(dialog).getByTestId('release-frees').textContent).toContain('10 GiB on GPU 1'));
    expect(within(dialog).getByTestId('release-fit').textContent).toContain('14.9 → 4.9 / 40 GiB');
    await waitFor(() => expect(within(dialog).getByTestId('release-affected').textContent).toContain('Speech-to-text, STT worker'));

    await confirm(dialog, 'Remove instance');
    await waitFor(() => expect(writes(calls)).toEqual(['PUT admin/model-residency/vllm/placement']));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] } }, reason: 'Clinic hours are over' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe('ReleaseDialog — scale down', () => {
  it('states replicas before → after and the memory freed, then removes one replica from the picked card', async () => {
    const calls = stubFetch(routes);
    const { dialog } = open({ kind: 'scale-down', serviceKey: 'vllm:asr', toReplicas: 1 });
    expect(within(dialog).getByRole('heading', { name: 'Scale down vLLM · asr' })).toBeDefined();
    expect(await within(dialog).findByText('Replicas 2 → 1')).toBeDefined();
    expect(within(dialog).getByTestId('release-frees').textContent).toContain('10 GiB');
    fireEvent.click(within(dialog).getByRole('radio', { name: /GPU 0/ }));

    await confirm(dialog, 'Scale down');
    await waitFor(() => expect(writes(calls)).toEqual(['PUT admin/model-residency/vllm/placement']));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ placement: { asr: { instances: [{ gpu: 1, replicas: 1 }] } }, reason: 'Clinic hours are over' });
  });
});

describe('ReleaseDialog — unload', () => {
  it('unloads a model from a residency service with the reason', async () => {
    const calls = stubFetch(routes);
    const { dialog } = open({ kind: 'unload', serviceKey: 'tts', modelKey: 'kokoro-82m' });
    expect(within(dialog).getByRole('heading', { name: 'Unload kokoro-82m' })).toBeDefined();
    await waitFor(() => expect(within(dialog).getByTestId('release-affected').textContent).toContain('No other service depends on Text-to-speech'));
    expect(within(dialog).getByText(/requests wait for a cold load/)).toBeDefined();

    await confirm(dialog, 'Unload');
    await waitFor(() => expect(writes(calls)).toEqual(['POST admin/model-residency/unload']));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ service: 'tts', modelRef: 'kokoro-82m', reason: 'Clinic hours are over' });
  });

  it('unloads a pinned model from a vLLM pool, naming the services that use the pool', async () => {
    const calls = stubFetch(routes);
    const { dialog } = open({ kind: 'unload', serviceKey: 'vllm:asr', modelKey: 'whisper-large-v3' });
    await waitFor(() => expect(within(dialog).getByTestId('release-affected').textContent).toContain('Speech-to-text, STT worker'));
    await confirm(dialog, 'Unload');
    await waitFor(() => expect(writes(calls)).toEqual(['POST admin/model-residency/vllm/unload']));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ modelRef: 'whisper-large-v3', pool: 'asr', force: true, reason: 'Clinic hours are over' });
  });

  it('renders nothing without a target', () => {
    stubFetch(routes);
    renderWithProviders(<ReleaseDialog open onOpenChange={() => undefined} target={null} />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
