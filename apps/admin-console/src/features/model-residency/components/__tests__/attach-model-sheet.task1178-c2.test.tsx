/**
 * TASK-1178 AC-9 — attach a compatible registry model to a service with a keep policy. The fit
 * check runs first (the residency dry run for tts / LM Studio / Ollama / nlp; the pool budget for a
 * vLLM pool), then the existing load path (`POST load` / `POST vllm/load`).
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { AttachModelSheet } from '../attach/attach-model-sheet';
import { readRoutes, stubFetch, writes, type Call } from './task1178-c2-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const GiB = 1024 ** 3;

function preview(fits: boolean) {
  return {
    service: 'tts',
    modelRef: 'indic-parler-tts',
    device: 'gpu1',
    needBytes: 1.9 * GiB,
    needSource: 'measured',
    freeBytes: fits ? 3.1 * GiB : 1 * GiB,
    headroomBytes: 0,
    unattributedBytes: null,
    shortfallBytes: fits ? 0 : 0.9 * GiB,
    fits,
    refusal: fits ? null : 'OVER_BUDGET',
    evictable: [],
    pinned: [],
    candidates: [],
    suggestedDevice: null,
    suggestionReason: null,
  };
}

function routes(fits = true) {
  return (call: Call): unknown => {
    if (call.method === 'POST' && call.path === 'admin/model-residency/load/preview') return preview(fits);
    if (call.method === 'POST' && call.path === 'admin/model-residency/policies') {
      return { id: 'p1', aiModelId: 'id-indic-parler-tts', service: 'tts', class: call.body?.['class'], idleTtlSeconds: null, version: 1 };
    }
    if (call.method === 'POST' && call.path === 'admin/model-residency/load') return Response.json({ outcome: 'accepted', operationId: 'op-1', model: {} }, { status: 202 });
    if (call.method === 'POST' && call.path === 'admin/model-residency/vllm/load') {
      return { outcome: 'pinned', pool: 'asr', modelRef: 'whisper-turbo', pins: [], evict: [], heartbeat: 'live', replicas: [] };
    }
    return readRoutes(call);
  };
}

function open(serviceKey: string) {
  const onOpenChange = vi.fn();
  renderWithProviders(<AttachModelSheet open onOpenChange={onOpenChange} serviceKey={serviceKey} />);
  return { sheet: screen.getByRole('dialog', { name: /Attach model/ }), onOpenChange };
}

describe('AttachModelSheet — a residency service (tts)', () => {
  it('lists only the models the service can run, marking the attached one', async () => {
    stubFetch(routes());
    const { sheet } = open('tts');
    expect((await within(sheet).findByRole('radio', { name: /indic-parler-tts/ })).hasAttribute('disabled')).toBe(false);
    expect(within(sheet).getByRole('radio', { name: /kokoro-82m/ }).hasAttribute('disabled')).toBe(true);
    expect(within(sheet).getByTestId('attach-model-kokoro-82m').textContent).toContain('Already attached');
    expect(within(sheet).queryByRole('radio', { name: /qwen3-8b/ })).toBeNull();
  });

  it('runs the fit check first, then saves the keep policy and loads with the reason', async () => {
    const calls = stubFetch(routes());
    const { sheet, onOpenChange } = open('tts');
    fireEvent.click(await within(sheet).findByRole('radio', { name: /indic-parler-tts/ }));
    const fit = await within(sheet).findByTestId('attach-fit');
    await waitFor(() => expect(fit.textContent).toContain('Fits'));
    expect(fit.textContent).toContain('needs 1.9 GiB');
    expect(writes(calls)).toEqual(['POST admin/model-residency/load/preview']);

    fireEvent.click(within(sheet).getByRole('radio', { name: /Keep warm/ }));
    const attach = within(sheet).getByRole('button', { name: 'Attach and load' });
    expect(attach.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'Voice read-back pilot' } });
    fireEvent.click(attach);

    await waitFor(() =>
      expect(writes(calls)).toEqual(['POST admin/model-residency/load/preview', 'POST admin/model-residency/policies', 'POST admin/model-residency/load']),
    );
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts[1]?.body).toEqual({ aiModelId: 'id-indic-parler-tts', service: 'tts', class: 'WARM', idleTtlSeconds: null });
    expect(posts[2]?.body).toEqual({ service: 'tts', modelRef: 'indic-parler-tts', pin: false, reason: 'Voice read-back pilot' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('updates the keep policy the model already has instead of creating a second one', async () => {
    const base = routes();
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.path === 'admin/model-residency/catalogue') {
        return {
          services: [
            { service: 'tts', models: [{ aiModelId: 'id-indic-parler-tts', keepPolicy: { kind: 'on_demand', policyId: 'p9', policyVersion: 3, idleTtlSeconds: null } }] },
          ],
        };
      }
      if (call.method === 'PATCH' && call.path === 'admin/model-residency/policies/p9') {
        return { id: 'p9', aiModelId: 'id-indic-parler-tts', service: 'tts', class: call.body?.['class'], idleTtlSeconds: null, version: 4 };
      }
      return base(call);
    });
    const { sheet } = open('tts');
    fireEvent.click(await within(sheet).findByRole('radio', { name: /indic-parler-tts/ }));
    await waitFor(() => expect(within(sheet).getByTestId('attach-fit').textContent).toContain('Fits'));
    fireEvent.click(within(sheet).getByRole('radio', { name: /Keep warm/ }));
    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'Voice read-back pilot' } });
    const attach = within(sheet).getByRole('button', { name: 'Attach and load' });
    await waitFor(() => expect(attach.hasAttribute('disabled')).toBe(false));
    fireEvent.click(attach);
    await waitFor(() =>
      expect(writes(calls)).toEqual(['POST admin/model-residency/load/preview', 'PATCH admin/model-residency/policies/p9', 'POST admin/model-residency/load']),
    );
  });

  it('blocks the attach when the fit check says it does not fit', async () => {
    stubFetch(routes(false));
    const { sheet } = open('tts');
    fireEvent.click(await within(sheet).findByRole('radio', { name: /indic-parler-tts/ }));
    await waitFor(() => expect(within(sheet).getByTestId('attach-fit').textContent).toContain('Does not fit'));
    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'x' } });
    expect(within(sheet).getByRole('button', { name: 'Attach and load' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('AttachModelSheet — a vLLM pool', () => {
  it('fit-checks against the pool budget and pins through the vLLM load path', async () => {
    const calls = stubFetch(routes());
    const { sheet } = open('vllm:asr');
    expect((await within(sheet).findByRole('radio', { name: /whisper-medium-ml/ })).hasAttribute('disabled')).toBe(true);
    expect(within(sheet).queryByRole('radio', { name: /qwen3-8b/ })).toBeNull();
    fireEvent.click(within(sheet).getByRole('radio', { name: /whisper-turbo/ }));
    const fit = within(sheet).getByTestId('attach-fit');
    expect(fit.textContent).toContain('3.1 → 9.1 / 10 GiB');
    expect(fit.textContent).toContain('Fits');

    fireEvent.change(within(sheet).getByLabelText(/Reason/), { target: { value: 'Faster partials' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Attach and load' }));
    await waitFor(() => expect(writes(calls)).toEqual(['POST admin/model-residency/vllm/load']));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ modelRef: 'whisper-turbo', pool: 'asr', reason: 'Faster partials' });
  });
});
