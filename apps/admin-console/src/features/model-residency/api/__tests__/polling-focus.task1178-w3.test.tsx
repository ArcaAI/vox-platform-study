/**
 * TASK-1178 wave 3 — Pause also stops the re-read on window focus and on reconnect (it stopped only the poll).
 * The shared test client keeps data fresh forever, so these tests use their own client with `staleTime: 0`,
 * which is where a focus re-read happens in the app.
 */

import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResidencyPollingPausedProvider } from '../polling';
import { useModelResidencyServices } from '../services';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

function Reader() {
  useModelResidencyServices();
  return null;
}

function mount(paused: boolean) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ observedAt: '2026-11-13T00:00:00Z', data: [] });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <ResidencyPollingPausedProvider value={paused}>
        <Reader />
      </ResidencyPollingPausedProvider>
    </QueryClientProvider>,
  );
  return calls;
}

async function refocus() {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
}

describe('Pause and window focus', () => {
  it('re-reads on focus while live', async () => {
    const calls = mount(false);
    await waitFor(() => expect(calls).toHaveLength(1));
    await refocus();
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('does not re-read on focus or reconnect while paused', async () => {
    const calls = mount(true);
    await waitFor(() => expect(calls).toHaveLength(1));
    await refocus();
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toHaveLength(1);
  });
});
