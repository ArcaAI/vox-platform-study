/**
 * TASK-1114 AC-3 (review U-2) — the runs page names the connection a model call ran on:
 * `{ connectionId: name }` for the working tenant's rows and the platform rows it inherits.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '@/test/render';
import { useRunConnectionNames } from '../use-run-connection-names';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>;
}

describe('useRunConnectionNames (workflow runs) — review U-2', () => {
  it('maps tenant rows to their name (else slug) and platform rows to "Platform · provider"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const path = new URL(String(input), 'http://test.local').pathname;
        if (path === '/api/hope/admin/providers/llm') return Response.json([{ id: 'conn-own', provider: 'openai', slug: 'openai-clinic', name: '  ' }, { provider: 'azure', version: 0 }]);
        if (path === '/api/hope/admin/providers/tts/platform-defaults') return Response.json({ connections: [{ id: 'conn-sys', provider: 'azure' }] });
        return Response.json({ message: 'Forbidden' }, { status: 403 });
      }),
    );
    const { result } = renderHook(() => useRunConnectionNames(), { wrapper });
    await waitFor(() => expect(result.current).toEqual({ 'conn-own': 'openai-clinic', 'conn-sys': 'Platform · azure' }));
  });
});
